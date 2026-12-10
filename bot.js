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

const PREFIX = '!';
const VERIFY_ROLE_ID = process.env.VERIFY_ROLE_ID || '1573028844263186542';
const PINK = 0xF28DB8;
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
});

const VERIFY_URL = (process.env.VERIFY_URL || '').replace(/\/$/, '');
const DISCORD_TOKEN = process.env.DISCORD_TOKEN;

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

  if (!VERIFY_URL) {
    return message.reply('❌ Chýba nastavenie VERIFY_URL v hostingu bota.');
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

const app = express();
app.use(express.json({ limit: '20kb' }));

// Render web pošle požiadavku sem; tajný kľúč musí byť rovnaký na oboch hostingoch.
app.post('/assign-role', async (req, res) => {
  const supplied = req.get('authorization') || '';
  const expected = `Bearer ${process.env.BOT_API_SECRET || ''}`;
  if (!process.env.BOT_API_SECRET || supplied !== expected) {
    return res.status(401).json({ ok: false, message: 'Unauthorized' });
  }

  const { guildId, userId } = req.body || {};
  if (!/^\d{17,20}$/.test(guildId || '') || !/^\d{17,20}$/.test(userId || '')) {
    return res.status(400).json({ ok: false, message: 'Neplatné ID servera alebo používateľa.' });
  }

  try {
    const guild = await client.guilds.fetch(guildId);
    const member = await guild.members.fetch(userId);
    const role = await guild.roles.fetch(VERIFY_ROLE_ID);
    if (!role) throw new Error(`Role ${VERIFY_ROLE_ID} nebyla nalezena.`);
    await member.roles.add(role, 'Úspěšné dokončení verifikace');
    return res.json({ ok: true, message: 'Hotovo! Role bola pridelená.' });
  } catch (error) {
    console.error('Pridelenie role zlyhalo:', error);
    return res.status(500).json({ ok: false, message: 'Nepodarilo sa prideliť rolu.' });
  }
});

app.get('/', (_req, res) => res.send('Emerald Bot role API is running.'));
app.listen(Number(process.env.SERVER_PORT || process.env.PORT || 3000), () => {
  console.log('Emerald Bot API server is running.');
});

client.once('ready', () => {
  console.log('--------------------------------');
  console.log(`🌸 ${client.user.tag} je online!`);
  console.log('🛡️ Verifikačný systém je pripravený.');
  console.log('--------------------------------');
});

if (!DISCORD_TOKEN) {
  console.error('Chýba DISCORD_TOKEN v Environment.');
  process.exit(1);
}
client.login(DISCORD_TOKEN);
