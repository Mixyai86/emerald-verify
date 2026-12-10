require('dotenv').config();

const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionsBitField,
} = require('discord.js');
const express = require('express');
const crypto = require('crypto');

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

const PREFIX = '!';
const VERIFY_ROLE_ID = '1573028844263186542';
const PINK = 0xF28DB8;
const PORT = Number(process.env.PORT || 3000);
const VERIFY_URL = (process.env.VERIFY_URL || '').replace(/\/$/, '');
const CLIENT_ID = process.env.CLIENT_ID;
const CLIENT_SECRET = process.env.CLIENT_SECRET;
const REDIRECT_URI = process.env.REDIRECT_URI;
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;

// Krátkodobé verifikačné relácie. Po reštarte procesu sa neaktívne relácie zrušia.
const verifySessions = new Map();
const oauthStates = new Map();

const app = express();
app.use(express.json({ limit: '20kb' }));

function makeId(bytes = 24) {
  return crypto.randomBytes(bytes).toString('hex');
}

function validSetup() {
  return Boolean(VERIFY_URL && CLIENT_ID && CLIENT_SECRET && REDIRECT_URI && DISCORD_TOKEN);
}

function pinkEmbed(title, description) {
  return new EmbedBuilder()
    .setColor(PINK)
    .setTitle(title)
    .setDescription(description)
    .setFooter({ text: 'Emerald Bot • Verifikační systém' })
    .setTimestamp();
}

// Admin príkaz: !verifypanel
client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;
  if (message.content.trim().toLowerCase() !== `${PREFIX}verifypanel`) return;

  if (!message.member.permissions.has(PermissionsBitField.Flags.Administrator)) {
    return message.reply({ content: '❌ Tento příkaz mohou použít pouze administrátoři.' });
  }

  if (!validSetup()) {
    return message.reply('❌ Verifikace není nakonfigurována. Zkontroluj proměnné v souboru `.env`.');
  }

  const panel = pinkEmbed(
    '🌸 Ověření člena',
    'Vítej na našem Discord serveru!\n\n' +
    'Pro získání přístupu na server dokonči krátkou obrázkovou CAPTCHA.\n\n' +
    '🧩 Přesuň chybějící dílek na správné místo.\n' +
    '📱 Funguje na počítači i mobilním telefonu.\n\n' +
    '**Klikni na tlačítko níže a začni ověření.**'
  );

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setLabel('Verify')
      .setEmoji('🌸')
      .setStyle(ButtonStyle.Link)
      .setURL(`${VERIFY_URL}/start/${message.guild.id}`)
  );

  await message.channel.send({ embeds: [panel], components: [row] });
});

// Vytvorenie OAuth relácie a presmerovanie na Discord prihlásenie.
app.get('/start/:guildId', (req, res) => {
  if (!validSetup()) return res.status(503).send('Verifikace momentálně není nakonfigurována.');
  const guildId = req.params.guildId;
  if (!/^\d{17,20}$/.test(guildId)) return res.status(400).send('Neplatný server.');

  const token = makeId();
  const state = makeId(16);
  verifySessions.set(token, { guildId, discordId: null, createdAt: Date.now(), completed: false });
  oauthStates.set(state, token);

  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'identify',
    state,
  });
  res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

app.get('/callback', async (req, res) => {
  const { code, state } = req.query;
  const token = oauthStates.get(state);
  oauthStates.delete(state);
  const session = verifySessions.get(token);
  if (!code || !session || Date.now() - session.createdAt > 10 * 60 * 1000) {
    return res.status(400).send('Ověřovací relace vypršela. Vrať se na Discord a klikni na Verify znovu.');
  }

  try {
    const tokenResponse = await fetch('https://discord.com/api/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
      }),
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenData.access_token) throw new Error('OAuth token nebyl získán.');

    const userResponse = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });
    const user = await userResponse.json();
    if (!userResponse.ok || !user.id) throw new Error('Nepodařilo se načíst Discord účet.');

    session.discordId = user.id;
    res.redirect(`/puzzle/${token}`);
  } catch (error) {
    console.error('OAuth chyba:', error);
    res.status(500).send('Přihlášení se nepodařilo. Zkus to prosím znovu.');
  }
});

app.get('/puzzle/:token', (req, res) => {
  const session = verifySessions.get(req.params.token);
  if (!session || !session.discordId || session.completed || Date.now() - session.createdAt > 10 * 60 * 1000) {
    return res.status(400).send('Tato ověřovací relace není platná. Vrať se na Discord a začni znovu.');
  }
  res.type('html').send(puzzlePage(req.params.token));
});

app.post('/api/complete', async (req, res) => {
  const { token, solved } = req.body || {};
  const session = verifySessions.get(token);
  if (!session || !session.discordId || session.completed || Date.now() - session.createdAt > 10 * 60 * 1000) {
    return res.status(400).json({ ok: false, message: 'Relace vypršela. Začni prosím znovu.' });
  }
  if (solved !== true) return res.status(400).json({ ok: false, message: 'CAPTCHA nebyla dokončena.' });

  try {
    const guild = await client.guilds.fetch(session.guildId);
    const member = await guild.members.fetch(session.discordId);
    const role = await guild.roles.fetch(VERIFY_ROLE_ID);
    if (!role) throw new Error(`Role ${VERIFY_ROLE_ID} nebyla nalezena.`);
    await member.roles.add(role, 'Úspěšné dokončení verifikace');
    session.completed = true;
    res.json({ ok: true, message: 'Hotovo! Role byla přidělena. Můžeš se vrátit na Discord.' });
    setTimeout(() => verifySessions.delete(token), 60 * 1000);
  } catch (error) {
    console.error('Přidání role selhalo:', error);
    res.status(500).json({ ok: false, message: 'Nepodařilo se přidělit roli. Kontaktuj administrátora.' });
  }
});

// Jednoduchá dotyková/myšová skladačka s jedním chybějícím dílkem.
function puzzlePage(token) {
  return `<!doctype html>
<html lang="cs"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<title>Ověření člena</title><style>
*{box-sizing:border-box}body{margin:0;min-height:100vh;background:linear-gradient(135deg,#ffe4ef,#f7c5dc);font-family:Arial,sans-serif;display:flex;align-items:center;justify-content:center;padding:18px;color:#672344}
.card{width:min(100%,470px);background:#fff9fc;border:1px solid #f5b7d0;border-radius:22px;padding:22px;box-shadow:0 12px 35px #a33b6730;text-align:center}
h1{margin:0 0 8px;color:#c02675}p{line-height:1.5}.board-wrap{display:flex;justify-content:center;margin:18px 0 12px}canvas{width:min(100%,360px);height:auto;touch-action:none;border-radius:12px;border:2px solid #e78bb5;background:#fce7f3}.hint{font-size:14px;color:#92506e}.status{min-height:42px;font-weight:bold;color:#a21caf;margin-top:12px}.btn{border:0;border-radius:12px;background:#d63384;color:white;padding:12px 20px;font-weight:bold;font-size:15px;cursor:pointer}.btn:disabled{opacity:.55}
</style></head><body><main class="card"><h1>🌸 Ověření člena</h1><p>Přesuň růžový dílek na prázdné místo v obrázku. Můžeš použít myš nebo prst.</p>
<div class="board-wrap"><canvas id="game" width="360" height="470"></canvas></div><div class="hint">Podrž dílek a přetáhni ho do zvýrazněného políčka.</div><div class="status" id="status"></div><button class="btn" id="retry">Nový obrázek</button></main>
<script>
const token=${JSON.stringify(token)};const c=document.getElementById('game'),ctx=c.getContext('2d'),statusEl=document.getElementById('status');
const N=3,S=108,OX=18,OY=18,TRAY_Y=365;let art=document.createElement('canvas'),a=art.getContext('2d'),missing=0,piece=null,drag=false,pos={x:126,y:TRAY_Y},offset={x:0,y:0},done=false;
art.width=art.height=N*S;
function makeArt(){let g=a.createLinearGradient(0,0,324,324);g.addColorStop(0,'#f9a8d4');g.addColorStop(1,'#a78bfa');a.fillStyle=g;a.fillRect(0,0,324,324);for(let i=0;i<18;i++){a.fillStyle=['#fff1f7','#fbcfe8','#c4b5fd','#f472b6'][i%4];a.beginPath();a.arc((i*71)%324,(i*113)%324,12+(i*7)%27,0,Math.PI*2);a.fill()}a.fillStyle='#9d174d';a.font='bold 30px Arial';a.textAlign='center';a.fillText('VERIFY',162,172);a.font='16px Arial';a.fillText('EMERALD COMMUNITY',162,198)}
function draw(){ctx.clearRect(0,0,c.width,c.height);ctx.fillStyle='#fff7fb';ctx.fillRect(0,0,c.width,c.height);for(let i=0;i<9;i++){let x=OX+(i%3)*S,y=OY+Math.floor(i/3)*S;if(i===missing){ctx.fillStyle='#fce7f3';ctx.fillRect(x,y,S,S);ctx.strokeStyle='#c02675';ctx.lineWidth=3;ctx.setLineDash([7,5]);ctx.strokeRect(x+2,y+2,S-4,S-4);ctx.setLineDash([])}else{ctx.drawImage(art,(i%3)*S,Math.floor(i/3)*S,S,S,x,y,S,S)}}ctx.fillStyle='#a21caf';ctx.font='bold 15px Arial';ctx.textAlign='center';ctx.fillText('PŘESUŇ DÍLEK SEM',180,354);ctx.drawImage(art,(missing%3)*S,Math.floor(missing/3)*S,S,S,pos.x,pos.y,S,S);ctx.strokeStyle='#c02675';ctx.lineWidth=3;ctx.strokeRect(pos.x,pos.y,S,S)}
function reset(){missing=Math.floor(Math.random()*9);pos={x:126,y:TRAY_Y};done=false;drag=false;statusEl.textContent='';draw()}function point(e){let r=c.getBoundingClientRect();return{x:(e.clientX-r.left)*c.width/r.width,y:(e.clientY-r.top)*c.height/r.height}}
c.addEventListener('pointerdown',e=>{if(done)return;let p=point(e);if(p.x>=pos.x&&p.x<=pos.x+S&&p.y>=pos.y&&p.y<=pos.y+S){drag=true;offset={x:p.x-pos.x,y:p.y-pos.y};c.setPointerCapture(e.pointerId)}});
c.addEventListener('pointermove',e=>{if(!drag)return;let p=point(e);pos={x:Math.max(0,Math.min(c.width-S,p.x-offset.x)),y:Math.max(0,Math.min(c.height-S,p.y-offset.y))};draw()});
c.addEventListener('pointerup',async()=>{if(!drag)return;drag=false;let tx=OX+(missing%3)*S,ty=OY+Math.floor(missing/3)*S;if(Math.abs(pos.x-tx)<45&&Math.abs(pos.y-ty)<45){pos={x:tx,y:ty};draw();done=true;statusEl.textContent='Ověřuji…';try{let r=await fetch('/api/complete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,solved:true})});let d=await r.json();statusEl.textContent=d.message;if(d.ok){document.getElementById('retry').disabled=true;statusEl.style.color='#15803d'}else{done=false;}}catch(e){statusEl.textContent='Nepodařilo se ověření. Zkus to znovu.';done=false}}else{pos={x:126,y:TRAY_Y};statusEl.textContent='To není správné místo. Zkus to znovu.';draw()}});
document.getElementById('retry').addEventListener('click',reset);makeArt();reset();
</script></body></html>`;
}

app.get('/', (_req, res) => res.send('Emerald Bot verification service is running.'));
app.listen(PORT, () => console.log(`🌸 Verifikační web běží na portu ${PORT}.`));

client.once('ready', () => {
  console.log('--------------------------------');
  console.log(`🌸 ${client.user.tag} je online!`);
  console.log('🛡️ Verifikační systém je připraven.');
  console.log('--------------------------------');
});

client.login(DISCORD_TOKEN);