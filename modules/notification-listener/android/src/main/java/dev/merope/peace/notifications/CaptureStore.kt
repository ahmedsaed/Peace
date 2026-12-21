package dev.merope.peace.notifications

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/** One message inside a conversation notification, and when it arrived. */
data class ListedMessage(val body: String, val at: Long)

/**
 * Where a captured message waits until the app is next opened.
 *
 * SharedPreferences rather than the app's SQLite database, deliberately. The
 * service runs with no React context and no open Drizzle connection, and
 * teaching Kotlin the schema would tie a native file to a migration history it
 * cannot see — the first `db:generate` would break capture with nothing to say
 * why. This store knows one shape, owns it completely, and hands it over.
 *
 * BOUNDED ON PURPOSE. If the app is never opened this must not grow without
 * limit, so the newest `MAX_ENTRIES` are kept and the oldest fall off. Losing
 * the oldest capture in a backlog of two hundred is a far better failure than
 * a preferences file that grows until it cannot be read.
 */
class CaptureStore(context: Context) {

  private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

  fun isEnabled(): Boolean = prefs.getBoolean(KEY_ENABLED, false)

  /** Set from JavaScript, so switching the feature off stops capture at once. */
  fun setEnabled(enabled: Boolean) {
    val edit = prefs.edit().putBoolean(KEY_ENABLED, enabled)
    // What arrived while this was off was not ours to read, and stays that way.
    if (enabled && !isEnabled()) {
      edit.putLong(KEY_SINCE, System.currentTimeMillis()).remove(KEY_SEEN)
    }
    edit.apply()
  }

  /** Whether a capture should also be READ while the app is closed. */
  fun isBackgroundRead(): Boolean = prefs.getBoolean(KEY_BACKGROUND_READ, false)

  fun setBackgroundRead(enabled: Boolean) {
    prefs.edit().putBoolean(KEY_BACKGROUND_READ, enabled).apply()
  }

  /** A message with only its words to go by: the app gave no time for it. */
  @Synchronized
  fun add(sender: String, body: String, packageName: String, postedAt: Long) {
    save(listOf(entry(sender, body, packageName, postedAt)))
  }

  /**
   * What is new in a conversation notification.
   *
   * A messaging app posts the whole conversation again whenever a message
   * arrives, and may fold several arrivals into one post. So the LAST message is
   * always taken, and so is every other one newer than the last seen from this
   * sender. With nothing seen yet that is anything since capturing was switched
   * on, and when even that is unknown (an install from before 1.43.1) the last
   * message alone: older ones are history nobody asked to have read.
   *
   * Taking the last one unconditionally offers a plain re-post again. The app
   * recognises it by its time (`recordCaptures`).
   */
  @Synchronized
  fun addConversation(
    sender: String,
    messages: List<ListedMessage>,
    packageName: String,
    postedAt: Long,
  ) {
    val last = messages.last()
    val seen = readSeen()
    // Hashed: this remembers everyone who texts, not only banks, and needs no names.
    val who = sender.hashCode().toString()
    val since =
      if (seen.has(who)) seen.optLong(who) else prefs.getLong(KEY_SINCE, Long.MAX_VALUE)

    save(
      messages.dropLast(1).filter { it.at > since }.map {
        entry(sender, it.body, packageName, it.at, it.at)
      } + entry(sender, last.body, packageName, postedAt, last.at)
    )

    seen.put(who, maxOf(last.at, seen.optLong(who)))
    if (seen.length() > MAX_ENTRIES) {
      seen.keys().asSequence().minByOrNull { seen.optLong(it) }?.let { seen.remove(it) }
    }
    prefs.edit().putString(KEY_SEEN, seen.toString()).apply()
  }

  private fun entry(
    sender: String,
    body: String,
    packageName: String,
    postedAt: Long,
    messageAt: Long? = null,
  ) =
    JSONObject().apply {
      put("sender", sender)
      put("body", body)
      put("packageName", packageName)
      put("postedAt", postedAt)
      if (messageAt != null) put("messageAt", messageAt)
    }

  /** One write for the lot: each one tells a running app that something arrived. */
  private fun save(incoming: List<JSONObject>) {
    val existing = read()
    val before = existing.length()
    for (item in incoming) if (!holds(existing, item)) existing.put(item)
    if (existing.length() == before) return

    // Keep the newest, drop the oldest.
    val trimmed = JSONArray()
    val start = maxOf(0, existing.length() - MAX_ENTRIES)
    for (i in start until existing.length()) trimmed.put(existing.get(i))

    prefs.edit().putString(KEY_ENTRIES, trimmed.toString()).apply()
  }

  /**
   * Is this message already waiting? Sender, words and the message's OWN time.
   * Never the posted time: a re-post carries a new one for the same message.
   */
  private fun holds(existing: JSONArray, item: JSONObject): Boolean =
    (0 until existing.length()).any { i ->
      val entry = existing.optJSONObject(i)
      entry != null &&
        entry.optString("sender") == item.optString("sender") &&
        entry.optString("body") == item.optString("body") &&
        entry.optLong("messageAt") == item.optLong("messageAt")
    }

  private fun readSeen(): JSONObject =
    try {
      JSONObject(prefs.getString(KEY_SEEN, "{}") ?: "{}")
    } catch (_: Exception) {
      JSONObject()
    }

  /**
   * Hand everything over and forget it.
   *
   * Read and clear in ONE synchronized step. Two calls — take, then clear —
   * would drop anything that arrived in between, which is exactly when a
   * message is most likely to arrive: the app has just been opened and the
   * phone is awake.
   */
  @Synchronized
  fun drain(): String {
    val entries = prefs.getString(KEY_ENTRIES, EMPTY) ?: EMPTY
    prefs.edit().remove(KEY_ENTRIES).apply()
    return entries
  }

  /** How many are waiting, without consuming them. */
  @Synchronized
  fun pendingCount(): Int = read().length()

  private fun read(): JSONArray =
    try {
      JSONArray(prefs.getString(KEY_ENTRIES, EMPTY) ?: EMPTY)
    } catch (_: Exception) {
      // A corrupt store must never stop the app from starting. Losing captures
      // that could not be read is the smallest possible loss here.
      JSONArray()
    }

  companion object {
    const val PREFS = "peace.notifications"
    const val KEY_ENTRIES = "entries"
    const val KEY_ENABLED = "enabled"
    const val KEY_BACKGROUND_READ = "backgroundRead"
    /** When capturing was last switched on. */
    const val KEY_SINCE = "since"
    /** Hashed sender to the time of the newest message seen from them. */
    const val KEY_SEEN = "seen"
    const val EMPTY = "[]"
    const val MAX_ENTRIES = 200
  }
}
