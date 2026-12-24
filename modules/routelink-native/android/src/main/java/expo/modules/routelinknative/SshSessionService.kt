package expo.modules.routelinknative

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat

/** Notification texts for an open SSH session; the app hands them over with sshOpen (localised). */
data class SshNotificationTexts(
  val channel: String = "SSH",
  val title: String = "SSH session",
  val text: String = "Kept open while the app is in the background",
  val disconnect: String = "Disconnect",
)

/**
 * Keeps the app's process running while a terminal session is open, so leaving the app for a moment does not
 * freeze it and drop the connection (Android's cached-app freezer and vendor battery savers such as HyperOS
 * cut the network of background apps). Runs from the first open shell to the last closed one; the
 * notification's Disconnect action closes every shell.
 */
class SshSessionService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    // Every start goes through startForeground first: Android insists on it after startForegroundService.
    val started = startForegroundSafely()
    when (intent?.action) {
      ACTION_DISCONNECT -> {
        running = false
        onDisconnect?.invoke()
        finish()
      }
      ACTION_STOP -> finish()
      else -> if (!started) finish()
    }
    return START_NOT_STICKY
  }

  /** The app was swiped away: its shells go with it. */
  override fun onTaskRemoved(rootIntent: Intent?) {
    running = false
    onDisconnect?.invoke()
    finish()
  }

  private fun finish() {
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  private fun startForegroundSafely(): Boolean = try {
    val t = texts
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel(CHANNEL_ID, t.channel, NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
    )
    val notification = NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(smallIcon())
      .setContentTitle(t.title)
      .setContentText(t.text)
      .setOngoing(true)
      .setSilent(true)
      .setCategory(NotificationCompat.CATEGORY_SERVICE)
      .setContentIntent(openIntent())
      .addAction(0, t.disconnect, disconnectIntent())
      .build()
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE else 0
    ServiceCompat.startForeground(this, NOTIFICATION_ID, notification, type)
    true
  } catch (e: Exception) {
    // Background-start limits or a missing type prerequisite: the shell still works while the app is open.
    false
  }

  private fun openIntent(): PendingIntent {
    val intent = packageManager.getLaunchIntentForPackage(packageName) ?: Intent().setPackage(packageName)
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(this, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun disconnectIntent(): PendingIntent = PendingIntent.getService(
    this,
    1,
    Intent(this, SshSessionService::class.java).setAction(ACTION_DISCONNECT),
    PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
  )

  /** The app's notification glyph (expo-notifications' `notification_icon`), else the launcher icon. */
  private fun smallIcon(): Int {
    val id = resources.getIdentifier("notification_icon", "drawable", packageName)
    return if (id != 0) id else applicationInfo.icon
  }

  companion object {
    private const val CHANNEL_ID = "ssh-session"
    private const val NOTIFICATION_ID = 7342
    private const val ACTION_START = "expo.modules.routelinknative.ssh.START"
    private const val ACTION_STOP = "expo.modules.routelinknative.ssh.STOP"
    private const val ACTION_DISCONNECT = "expo.modules.routelinknative.ssh.DISCONNECT"

    @Volatile var texts = SshNotificationTexts()

    /** Closes every shell (set by the module). */
    @Volatile var onDisconnect: (() -> Unit)? = null

    @Volatile private var running = false

    /** Called with the number of open shells after each open and close. */
    fun update(context: Context, openShells: Int) {
      val app = context.applicationContext
      if (openShells > 0 && !running) {
        running = true
        try {
          ContextCompat.startForegroundService(app, Intent(app, SshSessionService::class.java).setAction(ACTION_START))
        } catch (e: Exception) {
          running = false
        }
      } else if (openShells == 0 && running) {
        running = false
        // Through onStartCommand rather than stopService, so a stop right after the start still runs
        // startForeground first; the service is in the foreground, so this start is allowed from the background.
        try {
          app.startService(Intent(app, SshSessionService::class.java).setAction(ACTION_STOP))
        } catch (e: Exception) {
          app.stopService(Intent(app, SshSessionService::class.java))
        }
      }
    }
  }
}
