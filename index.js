// ==========================================
// Protection Bot - index.js
// Created by: سكونا العتيبي
// ==========================================

require("dotenv").config();

const {
  Client,
  GatewayIntentBits,
  Partials,
  AuditLogEvent,
  ChannelType,
  PermissionsBitField,
} = require("discord.js");

if (!process.env.BOT_TOKEN) {
  console.error("BOT_TOKEN is missing in .env");
  process.exit(1);
}

const CONFIG = {
  TOKEN: process.env.BOT_TOKEN,
  PREFIX: "!",
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildWebhooks,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.GuildMember, Partials.Channel, Partials.Role, Partials.Message],
});

let protectionEnabled = true;
const guildLogChannels = new Map();
const whitelistSet = new Set();

const roleCache = new Map();
const channelCache = new Map();
const botCreatedChannels = new Set();
const webhookCache = new Map();
const guildCache = new Map();

function extractChannelData(channel) {
  const overwrites = channel.permissionOverwrites?.cache
    ? channel.permissionOverwrites.cache.map((ow) => ({
        id: ow.id,
        type: ow.type,
        allow: ow.allow.bitfield,
        deny: ow.deny.bitfield,
      }))
    : [];

  return {
    name: channel.name,
    type: channel.type,
    topic: channel.topic || null,
    nsfw: Boolean(channel.nsfw),
    bitrate: channel.bitrate || undefined,
    userLimit: channel.userLimit || undefined,
    rateLimitPerUser: channel.rateLimitPerUser || 0,
    parentId: channel.parentId || null,
    overwrites,
  };
}

function cacheGuildData(guild) {
  guildCache.set(guild.id, {
    name: guild.name,
    iconURL: guild.iconURL({ extension: "png", size: 1024 }) || null,
  });

  guild.roles.cache.forEach((role) => {
    if (role.id !== guild.id) {
      roleCache.set(role.id, {
        name: role.name,
        color: role.color,
        permissions: role.permissions.bitfield,
        hoist: role.hoist,
        mentionable: role.mentionable,
        position: role.position,
      });
    }
  });

  guild.channels.cache.forEach((channel) => {
    channelCache.set(channel.id, extractChannelData(channel));
  });
}

async function getBotMember(guild) {
  return guild.members.me || (await guild.members.fetchMe().catch(() => null));
}

async function isAboveBot(guild, member) {
  if (!member || !guild) return false;
  if (member.id === guild.ownerId) return true;

  const botMember = await getBotMember(guild);
  if (!botMember) return false;

  return member.roles.highest.position > botMember.roles.highest.position;
}

async function sendLog(guild, message) {
  const logChannelId = guildLogChannels.get(guild.id);
  if (!logChannelId) return;

  const logChannel = guild.channels.cache.get(logChannelId);
  if (!logChannel || !logChannel.isTextBased()) return;

  try {
    await logChannel.send(message);
  } catch (_) {}
}

async function shouldIgnoreTargetOrExecutor(guild, userId) {
  if (!protectionEnabled) return true;
  if (!userId) return true;
  if (userId === client.user.id) return true;
  if (userId === guild.ownerId) return true;
  if (whitelistSet.has(userId)) return true;

  const botMember = await getBotMember(guild);
  if (!botMember) return true;

  const member = await guild.members.fetch(userId).catch(() => null);
  if (!member) return true;

  if (member.roles.highest.position >= botMember.roles.highest.position) {
    return true;
  }

  return false;
}

async function stripMemberRolesById(guild, userId, reason) {
  if (await shouldIgnoreTargetOrExecutor(guild, userId)) return false;

  const botMember = await getBotMember(guild);
  const member = await guild.members.fetch(userId).catch(() => null);
  if (!botMember || !member) return false;

  if (member.roles.highest.position >= botMember.roles.highest.position) {
    return false;
  }

  const removableRoles = member.roles.cache.filter(
    (role) => role.id !== guild.id && role.editable && role.position < botMember.roles.highest.position
  );

  if (removableRoles.size > 0) {
    await member.roles.remove(removableRoles, reason).catch(() => {});
  }

  return true;
}

async function getRecentAuditExecutor(guild, type, targetId = null) {
  try {
    const logs = await guild.fetchAuditLogs({ type, limit: 5 });
    const now = Date.now();
    const entry = logs.entries.find((e) => {
      const isRecent = now - e.createdTimestamp < 6000;
      const matchesTarget = targetId ? e.target?.id === targetId : true;
      return isRecent && matchesTarget;
    });
    return entry ? entry.executor?.id : null;
  } catch (_) {
    return null;
  }
}

client.once("ready", async () => {
  console.log(`Logged in as ${client.user.tag} - Protection System Active`);
  for (const [, guild] of client.guilds.cache) {
    cacheGuildData(guild);
    try {
      const webhooks = await guild.fetchWebhooks();
      webhooks.forEach((wh) => {
        if (!webhookCache.has(wh.channelId)) {
          webhookCache.set(wh.channelId, new Map());
        }
        webhookCache.get(wh.channelId).set(wh.id, {
          name: wh.name,
          avatarURL: wh.avatarURL(),
        });
      });
    } catch (_) {}
  }
});

client.on("messageCreate", async (message) => {
  if (!message.guild || message.author.bot) return;
  if (!message.content.startsWith(CONFIG.PREFIX)) return;

  const args = message.content.slice(CONFIG.PREFIX.length).trim().split(/\s+/);
  const command = (args.shift() || "").toLowerCase();

  const adminCommands = ["sec", "logprv", "whitelist", "showwhite", "revomewhitelist"];
  if (!adminCommands.includes(command)) return;

  const member =
    message.member || (await message.guild.members.fetch(message.author.id).catch(() => null));
  const allowed = await isAboveBot(message.guild, member);
  if (!allowed) return;

  if (command === "sec") {
    const stateArg = (args[0] || "").toLowerCase();
    if (stateArg === "on" || stateArg === "open" || stateArg === "1") {
      protectionEnabled = true;
    } else if (stateArg === "off" || stateArg === "close" || stateArg === "0") {
      protectionEnabled = false;
    } else {
      protectionEnabled = !protectionEnabled;
    }

    await message
      .reply(protectionEnabled ? "تم تفعيل نظام الحماية بنجاح." : "تم إيقاف نظام الحماية مؤقتا.")
      .catch(() => {});
    await sendLog(
      message.guild,
      `تم ${protectionEnabled ? "تشغيل" : "إيقاف"} الحماية بواسطة <@${message.author.id}>.`
    );
    return;
  }

  if (command === "logprv") {
    const guild = message.guild;
    const botMember = await getBotMember(guild);

    const overwrites = [
      {
        id: guild.id,
        deny: [PermissionsBitField.Flags.ViewChannel],
      },
    ];

    if (botMember) {
      overwrites.push({
        id: botMember.id,
        allow: [
          PermissionsBitField.Flags.ViewChannel,
          PermissionsBitField.Flags.SendMessages,
          PermissionsBitField.Flags.ReadMessageHistory,
        ],
      });
    }

    guild.members.cache.forEach((m) => {
      if (
        m.id === guild.ownerId ||
        (botMember && m.roles.highest.position > botMember.roles.highest.position)
      ) {
        overwrites.push({
          id: m.id,
          allow: [
            PermissionsBitField.Flags.ViewChannel,
            PermissionsBitField.Flags.ReadMessageHistory,
          ],
        });
      }
    });

    const logChannel = await guild.channels
      .create({
        name: "protection-log",
        type: ChannelType.GuildText,
        permissionOverwrites: overwrites,
        reason: "إنشاء روم لوق الحماية الخاص عبر أمر !logprv",
      })
      .catch(() => null);

    if (!logChannel) {
      await message
        .reply("تعذر إنشاء روم اللوق، تأكد من صلاحية Manage Channels للبوت.")
        .catch(() => {});
      return;
    }

    botCreatedChannels.add(logChannel.id);
    channelCache.set(logChannel.id, extractChannelData(logChannel));
    guildLogChannels.set(guild.id, logChannel.id);

    await message
      .reply(`تم إنشاء روم اللوق الخاص <#${logChannel.id}> وتعيينه لسجل الحماية.`)
      .catch(() => {});
    await logChannel.send(`تم تفعيل روم اللوق الخاص بواسطة <@${message.author.id}>.`);
    return;
  }

  if (command === "whitelist") {
    const rawTarget = args[0] || "";
    const targetId = rawTarget.replace(/[<@!>]/g, "").trim();

    if (!/^\d{15,21}$/.test(targetId)) {
      await message
        .reply("يرجى كتابة آيدي صحيح بعد الأمر مثل: !whitelist 123456789012345678")
        .catch(() => {});
      return;
    }

    whitelistSet.add(targetId);
    await message.reply(`تمت إضافة <@${targetId}> (${targetId}) إلى الوايت لست.`).catch(() => {});
    await sendLog(
      message.guild,
      `تمت إضافة (${targetId}) إلى الوايت لست بواسطة <@${message.author.id}>.`
    );
    return;
  }

  if (command === "showwhite") {
    const list = Array.from(whitelistSet);
    if (list.length === 0) {
      await message.reply("قائمة الوايت لست فارغة حاليا.").catch(() => {});
      return;
    }

    const formatted = list.map((id, index) => `${index + 1}. <@${id}> (${id})`).join("\n");
    await message.reply(`قائمة الوايت لست:\n${formatted}`).catch(() => {});
    return;
  }

  if (command === "revomewhitelist") {
    const rawTarget = args[0] || "";
    const targetId = rawTarget.replace(/[<@!>]/g, "").trim();

    if (!/^\d{15,21}$/.test(targetId)) {
      await message
        .reply("يرجى كتابة آيدي صحيح بعد الأمر مثل: !revomewhitelist 123456789012345678")
        .catch(() => {});
      return;
    }

    if (!whitelistSet.has(targetId)) {
      await message.reply(`الآيدي (${targetId}) غير موجود في الوايت لست.`).catch(() => {});
      return;
    }

    whitelistSet.delete(targetId);
    await message.reply(`تمت إزالة <@${targetId}> (${targetId}) من الوايت لست.`).catch(() => {});
    await sendLog(
      message.guild,
      `تمت إزالة (${targetId}) من الوايت لست بواسطة <@${message.author.id}>.`
    );
  }
});

client.on("guildMemberUpdate", async (oldMember, newMember) => {
  if (!protectionEnabled) return;

  const guild = newMember.guild;
  const addedRoles = newMember.roles.cache.filter((role) => !oldMember.roles.cache.has(role.id));
  const addedAdminRole = addedRoles.find((role) =>
    role.permissions.has(PermissionsBitField.Flags.Administrator)
  );

  if (!addedAdminRole) return;

  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.MemberRoleUpdate, newMember.id);
  const strippedReceiver = await stripMemberRolesById(
    guild,
    newMember.id,
    "تم إعطاؤه رتبة Administrator بدون إذن - حماية السيرفر"
  );
  const strippedExecutor = await stripMemberRolesById(
    guild,
    executorId,
    "أعطى رتبة Administrator لعضو بدون إذن - حماية السيرفر"
  );

  if (strippedReceiver || strippedExecutor) {
    await sendLog(
      guild,
      `رصد إعطاء رتبة Administrator (${addedAdminRole.name}) للعضو <@${newMember.id}> بواسطة <@${executorId || "غير معروف"}> وتم سحب الرتب.`
    );
  }
});

client.on("guildUpdate", async (oldGuild, newGuild) => {
  if (!protectionEnabled) return;

  const saved = guildCache.get(newGuild.id) || {
    name: oldGuild.name,
    iconURL: oldGuild.iconURL({ extension: "png", size: 1024 }) || null,
  };

  let finalName = newGuild.name;
  let finalIcon = newGuild.iconURL({ extension: "png", size: 1024 }) || null;

  if (oldGuild.name !== newGuild.name) {
    const executorId = await getRecentAuditExecutor(newGuild, AuditLogEvent.GuildUpdate, newGuild.id);
    const acted = await stripMemberRolesById(
      newGuild,
      executorId,
      "تم تغيير اسم السيرفر بدون إذن - حماية السيرفر"
    );

    if (acted) {
      await newGuild.setName(saved.name, "إرجاع اسم السيرفر السابق تلقائيا").catch(() => {});
      finalName = saved.name;
      await sendLog(newGuild, `تم سحب رتب <@${executorId}> وإرجاع اسم السيرفر إلى (${saved.name}).`);
    }
  }

  if (oldGuild.icon !== newGuild.icon) {
    const executorId = await getRecentAuditExecutor(newGuild, AuditLogEvent.GuildUpdate, newGuild.id);
    const acted = await stripMemberRolesById(
      newGuild,
      executorId,
      "تم تغيير صورة السيرفر بدون إذن - حماية السيرفر"
    );

    if (acted && saved.iconURL) {
      await newGuild.setIcon(saved.iconURL, "إرجاع صورة السيرفر السابقة تلقائيا").catch(() => {});
      finalIcon = saved.iconURL;
      await sendLog(newGuild, `تم سحب رتب <@${executorId}> وإرجاع صورة السيرفر السابقة.`);
    }
  }

  guildCache.set(newGuild.id, {
    name: finalName,
    iconURL: finalIcon,
  });
});

client.on("guildMemberAdd", async (member) => {
  if (!protectionEnabled) return;
  if (!member.user.bot) return;
  if (member.id === client.user.id) return;

  const guild = member.guild;
  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.BotAdd, member.id);
  const acted = await stripMemberRolesById(guild, executorId, "تم إدخال بوت بدون إذن - حماية السيرفر");

  if (acted) {
    await member.kick("طرد بوت تم إضافته بدون إذن - حماية السيرفر").catch(() => {});
    await sendLog(
      guild,
      `تم سحب رتب <@${executorId}> وطرد البوت (${member.user.tag}) بسبب إدخاله للسيرفر.`
    );
  }
});

client.on("roleCreate", async (role) => {
  if (!protectionEnabled) return;

  const guild = role.guild;
  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.RoleCreate, role.id);
  const acted = await stripMemberRolesById(guild, executorId, "تم إنشاء رتبة بدون إذن - حماية السيرفر");

  if (acted) {
    await role.delete("حذف رتبة تم إنشاؤها أثناء مخالفة الحماية").catch(() => {});
    await sendLog(guild, `تم سحب رتب <@${executorId}> وحذف الرتبة الجديدة (${role.name}) بسبب إنشاء رتبة.`);
  }
});

client.on("roleDelete", async (role) => {
  const guild = role.guild;
  const saved = roleCache.get(role.id);
  roleCache.delete(role.id);

  if (!protectionEnabled) return;

  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.RoleDelete, role.id);
  const acted = await stripMemberRolesById(guild, executorId, "تم حذف رتبة بدون إذن - حماية السيرفر");

  if (acted && saved) {
    const restored = await guild.roles
      .create({
        name: saved.name,
        color: saved.color,
        permissions: saved.permissions,
        hoist: saved.hoist,
        mentionable: saved.mentionable,
        reason: "استرجاع رتبة محذوفة تلقائيا بواسطة نظام الحماية",
      })
      .catch(() => null);

    if (restored) {
      roleCache.set(restored.id, {
        ...saved,
        position: restored.position,
      });
    }

    await sendLog(guild, `تم سحب رتب <@${executorId}> واسترجاع الرتبة المحذوفة (${saved.name}).`);
  }
});

client.on("roleUpdate", async (oldRole, newRole) => {
  const guild = newRole.guild;
  const previousName = roleCache.get(oldRole.id)?.name || oldRole.name;
  let restoredName = newRole.name;

  if (protectionEnabled) {
    const addedAdminPerm =
      !oldRole.permissions.has(PermissionsBitField.Flags.Administrator) &&
      newRole.permissions.has(PermissionsBitField.Flags.Administrator);

    if (addedAdminPerm) {
      const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.RoleUpdate, newRole.id);
      const acted = await stripMemberRolesById(
        guild,
        executorId,
        "تم إضافة صلاحية Administrator لرتبة بدون إذن - حماية السيرفر"
      );

      if (acted && newRole.editable) {
        const cleanedPerms = newRole.permissions.remove(PermissionsBitField.Flags.Administrator);
        await newRole
          .setPermissions(cleanedPerms, "إزالة صلاحية Administrator المضافة بدون إذن")
          .catch(() => {});
        await sendLog(
          guild,
          `تم سحب رتب <@${executorId}> وإزالة صلاحية Administrator من رتبة (${newRole.name}).`
        );
      }
    }

    if (oldRole.name !== newRole.name) {
      const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.RoleUpdate, newRole.id);
      const acted = await stripMemberRolesById(
        guild,
        executorId,
        "تم تغيير اسم رتبة بدون إذن - حماية السيرفر"
      );

      if (acted) {
        await newRole.setName(previousName, "إرجاع اسم الرتبة السابق تلقائيا").catch(() => {});
        restoredName = previousName;
        await sendLog(guild, `تم سحب رتب <@${executorId}> وإرجاع اسم الرتبة إلى (${previousName}).`);
      }
    }
  }

  roleCache.set(newRole.id, {
    name: restoredName,
    color: newRole.color,
    permissions: newRole.permissions.bitfield,
    hoist: newRole.hoist,
    mentionable: newRole.mentionable,
    position: newRole.position,
  });
});

client.on("channelCreate", async (channel) => {
  if (!channel.guild) return;
  const guild = channel.guild;
  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.ChannelCreate, channel.id);

  if (executorId === client.user.id) {
    botCreatedChannels.add(channel.id);
    channelCache.set(channel.id, extractChannelData(channel));
    return;
  }

  if (!protectionEnabled) {
    channelCache.set(channel.id, extractChannelData(channel));
    return;
  }

  const acted = await stripMemberRolesById(guild, executorId, "تم إنشاء روم بدون إذن - حماية السيرفر");
  if (acted) {
    await channel.delete("حذف روم تم إنشاؤه أثناء مخالفة الحماية").catch(() => {});
    await sendLog(guild, `تم سحب رتب <@${executorId}> وحذف الروم (${channel.name}) بسبب إنشاء روم.`);
  } else {
    channelCache.set(channel.id, extractChannelData(channel));
  }
});

client.on("channelDelete", async (channel) => {
  if (!channel.guild) return;
  const guild = channel.guild;
  const saved = channelCache.get(channel.id) || extractChannelData(channel);
  channelCache.delete(channel.id);
  const wasBotChannel = botCreatedChannels.has(channel.id);
  botCreatedChannels.delete(channel.id);

  if (!protectionEnabled) return;

  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.ChannelDelete, channel.id);
  const acted = await stripMemberRolesById(guild, executorId, "تم حذف روم بدون إذن - حماية السيرفر");

  if (acted && saved) {
    const createOptions = {
      name: saved.name,
      type: saved.type,
      topic: saved.topic || undefined,
      nsfw: saved.nsfw,
      parent: saved.parentId || undefined,
      rateLimitPerUser: saved.rateLimitPerUser,
      permissionOverwrites: saved.overwrites,
      reason: "استرجاع روم محذوف تلقائيا بواسطة نظام الحماية",
    };

    if (saved.type === ChannelType.GuildVoice || saved.type === ChannelType.GuildStageVoice) {
      if (saved.bitrate) createOptions.bitrate = saved.bitrate;
      if (saved.userLimit) createOptions.userLimit = saved.userLimit;
    }

    const restored = await guild.channels.create(createOptions).catch(() => null);
    if (restored) {
      channelCache.set(restored.id, extractChannelData(restored));
      if (wasBotChannel) botCreatedChannels.add(restored.id);
      if (guildLogChannels.get(guild.id) === channel.id) {
        guildLogChannels.set(guild.id, restored.id);
      }
    }

    await sendLog(guild, `تم سحب رتب <@${executorId}> واسترجاع الروم المحذوف (${saved.name}).`);
  }
});

client.on("channelUpdate", async (oldChannel, newChannel) => {
  if (!newChannel.guild) return;
  const guild = newChannel.guild;
  const saved = channelCache.get(oldChannel.id);
  const previousName = saved?.name || oldChannel.name;
  let finalName = newChannel.name;

  if (protectionEnabled && oldChannel.name !== newChannel.name) {
    const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.ChannelUpdate, newChannel.id);
    const acted = await stripMemberRolesById(
      guild,
      executorId,
      "تم تغيير اسم روم بدون إذن - حماية السيرفر"
    );

    if (acted) {
      await newChannel.setName(previousName, "إرجاع اسم الروم السابق تلقائيا").catch(() => {});
      finalName = previousName;
      await sendLog(guild, `تم سحب رتب <@${executorId}> وإرجاع اسم الروم إلى (${previousName}).`);
    }
  }

  channelCache.set(newChannel.id, {
    ...extractChannelData(newChannel),
    name: finalName,
  });
});

client.on("webhooksUpdate", async (channel) => {
  if (!channel.guild || !protectionEnabled) return;
  const guild = channel.guild;

  const oldMap = webhookCache.get(channel.id) || new Map();
  const currentWebhooks = await guild.fetchWebhooks().catch(() => null);
  if (!currentWebhooks) return;

  const channelCurrentWebhooks = currentWebhooks.filter((wh) => wh.channelId === channel.id);
  const newMap = new Map();

  channelCurrentWebhooks.forEach((wh) => {
    newMap.set(wh.id, {
      name: wh.name,
      avatarURL: wh.avatarURL(),
    });
  });

  for (const [whId, wh] of channelCurrentWebhooks) {
    if (!oldMap.has(whId)) {
      const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.WebhookCreate, wh.id);
      if (executorId === client.user.id) continue;

      const acted = await stripMemberRolesById(
        guild,
        executorId,
        "تم إنشاء ويب هوك بدون إذن - حماية السيرفر"
      );
      if (acted) {
        await wh.delete("حذف ويب هوك تم إنشاؤه أثناء مخالفة الحماية").catch(() => {});
        newMap.delete(whId);
        await sendLog(guild, `تم سحب رتب <@${executorId}> وحذف الويب هوك (${wh.name}) في روم ${channel.name}.`);
      }
    }
  }

  for (const [oldId, oldData] of oldMap) {
    if (!newMap.has(oldId)) {
      const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.WebhookDelete, oldId);
      if (executorId === client.user.id) continue;

      const acted = await stripMemberRolesById(
        guild,
        executorId,
        "تم حذف ويب هوك بدون إذن - حماية السيرفر"
      );
      if (acted) {
        const recreated = await channel
          .createWebhook({
            name: oldData.name,
            avatar: oldData.avatarURL || undefined,
            reason: "إعادة إنشاء ويب هوك محذوف تلقائيا بواسطة نظام الحماية",
          })
          .catch(() => null);

        if (recreated) {
          newMap.set(recreated.id, {
            name: recreated.name,
            avatarURL: recreated.avatarURL(),
          });
        }

        await sendLog(
          guild,
          `تم سحب رتب <@${executorId}> وإعادة إنشاء الويب هوك (${oldData.name}) في روم ${channel.name}.`
        );
      }
    }
  }

  webhookCache.set(channel.id, newMap);
});

client.login(CONFIG.TOKEN);