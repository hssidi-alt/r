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
} = require("discord.js");

const CONFIG = {
  TOKEN: process.env.BOT_TOKEN || "PUT_YOUR_BOT_TOKEN_HERE",
  LOG_CHANNEL_ID: process.env.LOG_CHANNEL_ID || "",
  WHITELIST_USERS: process.env.WHITELIST_USERS
    ? process.env.WHITELIST_USERS.split(",").map((id) => id.trim()).filter(Boolean)
    : [],
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildWebhooks,
  ],
  partials: [Partials.GuildMember, Partials.Channel, Partials.Role],
});

const roleCache = new Map();
const channelCache = new Map();
const botCreatedChannels = new Set();
const webhookCache = new Map();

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

async function sendLog(guild, message) {
  if (!CONFIG.LOG_CHANNEL_ID) return;
  const logChannel = guild.channels.cache.get(CONFIG.LOG_CHANNEL_ID);
  if (!logChannel || !logChannel.isTextBased()) return;
  try {
    await logChannel.send(message);
  } catch (_) {}
}

async function shouldIgnoreExecutor(guild, executorId) {
  if (!executorId) return true;
  if (executorId === client.user.id) return true;
  if (executorId === guild.ownerId) return true;
  if (CONFIG.WHITELIST_USERS.includes(executorId)) return true;

  const botMember = guild.members.me || (await guild.members.fetchMe().catch(() => null));
  if (!botMember) return true;

  const executorMember = await guild.members.fetch(executorId).catch(() => null);
  if (!executorMember) return true;

  if (executorMember.roles.highest.position >= botMember.roles.highest.position) {
    return true;
  }

  return false;
}

async function stripRoles(guild, executorId, reason) {
  if (await shouldIgnoreExecutor(guild, executorId)) return false;

  const botMember = guild.members.me || (await guild.members.fetchMe().catch(() => null));
  const executorMember = await guild.members.fetch(executorId).catch(() => null);
  if (!botMember || !executorMember) return false;

  if (executorMember.roles.highest.position >= botMember.roles.highest.position) {
    return false;
  }

  const removableRoles = executorMember.roles.cache.filter(
    (role) => role.id !== guild.id && role.editable && role.position < botMember.roles.highest.position
  );

  if (removableRoles.size > 0) {
    await executorMember.roles.remove(removableRoles, reason).catch(() => {});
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

client.on("roleCreate", async (role) => {
  const guild = role.guild;
  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.RoleCreate, role.id);
  const acted = await stripRoles(guild, executorId, "تم إنشاء رتبة بدون إذن - حماية السيرفر");

  if (acted) {
    await role.delete("حذف رتبة تم إنشاؤها أثناء مخالفة الحماية").catch(() => {});
    await sendLog(guild, `تم سحب رتب <@${executorId}> وحذف الرتبة الجديدة (${role.name}) بسبب إنشاء رتبة.`);
  }
});

client.on("roleDelete", async (role) => {
  const guild = role.guild;
  const saved = roleCache.get(role.id);
  roleCache.delete(role.id);

  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.RoleDelete, role.id);
  const acted = await stripRoles(guild, executorId, "تم حذف رتبة بدون إذن - حماية السيرفر");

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

  if (oldRole.name !== newRole.name) {
    const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.RoleUpdate, newRole.id);
    const acted = await stripRoles(guild, executorId, "تم تغيير اسم رتبة بدون إذن - حماية السيرفر");

    if (acted) {
      await newRole.setName(previousName, "إرجاع اسم الرتبة السابق تلقائيا").catch(() => {});
      restoredName = previousName;
      await sendLog(guild, `تم سحب رتب <@${executorId}> وإرجاع اسم الرتبة إلى (${previousName}).`);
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

  const acted = await stripRoles(guild, executorId, "تم إنشاء روم بدون إذن - حماية السيرفر");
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

  const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.ChannelDelete, channel.id);
  const acted = await stripRoles(guild, executorId, "تم حذف روم بدون إذن - حماية السيرفر");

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

  if (oldChannel.name !== newChannel.name) {
    const executorId = await getRecentAuditExecutor(guild, AuditLogEvent.ChannelUpdate, newChannel.id);
    const acted = await stripRoles(guild, executorId, "تم تغيير اسم روم بدون إذن - حماية السيرفر");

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
  if (!channel.guild) return;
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

      const acted = await stripRoles(guild, executorId, "تم إنشاء ويب هوك بدون إذن - حماية السيرفر");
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

      const acted = await stripRoles(guild, executorId, "تم حذف ويب هوك بدون إذن - حماية السيرفر");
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