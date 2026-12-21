package dev.merope.peace.notifications

import android.content.Context
import android.os.Build
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.common.LifecycleState
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener
import kotlin.coroutines.resume
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Reads captured messages while the app is closed, when the user asked for it.
 *
 * NO READING HAPPENS IN KOTLIN. This starts the app's JavaScript without a
 * screen and runs `PeaceBankRead` (`src/state/bank-background.ts`), which is
 * the same catch-up the app does when opened. A second reader written here
 * would be a second prompt, a second parser and a second place to be wrong.
 *
 * AN ACCELERATOR, NEVER THE MECHANISM. Android decides when this runs, and a
 * force-stop cancels it. Whatever it did not get to is still in the store, and
 * opening the app reads it.
 *
 * It waits for a CONNECTION, because a message is read by itself only once and
 * an attempt with no signal would spend that for nothing.
 */
class BankReadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {

  override suspend fun doWork(): Result {
    val store = CaptureStore(applicationContext)
    // Asked again here: the switch may have gone off while this waited, and an
    // earlier run, or the app itself, may have taken everything already.
    if (!store.isEnabled() || !store.isBackgroundRead() || store.pendingCount() == 0) {
      return Result.success()
    }

    withTimeoutOrNull(TIMEOUT_MS) {
      withContext(Dispatchers.Main) {
        val context = reactContext() ?: return@withContext
        // Open on screen: the app is told of the capture itself and reads it.
        if (context.lifecycleState == LifecycleState.RESUMED) return@withContext
        run(context)
      }
    } ?: Log.w(TAG, "gave up after ${TIMEOUT_MS}ms; the app reads the rest when opened")
    // Never `retry`: a message that failed is the user's to try again.
    return Result.success()
  }

  /** The app's JavaScript, started if this process has not got it running. */
  private suspend fun reactContext(): ReactContext? {
    val host = (applicationContext as? ReactApplication)?.reactHost ?: return null
    host.currentReactContext?.let { return it }
    return suspendCancellableCoroutine { continuation ->
      val listener =
        object : ReactInstanceEventListener {
          override fun onReactContextInitialized(context: ReactContext) {
            host.removeReactInstanceEventListener(this)
            if (continuation.isActive) continuation.resume(context)
          }
        }
      host.addReactInstanceEventListener(listener)
      continuation.invokeOnCancellation { host.removeReactInstanceEventListener(listener) }
      host.start()
    }
  }

  /** Runs the task and waits for it: Android may stop the process once we return. */
  private suspend fun run(context: ReactContext) {
    val tasks = HeadlessJsTaskContext.getInstance(context)
    suspendCancellableCoroutine { continuation ->
      var ours = -1
      val listener =
        object : HeadlessJsTaskEventListener {
          override fun onHeadlessJsTaskStart(taskId: Int) = Unit

          override fun onHeadlessJsTaskFinish(taskId: Int) {
            if (taskId != ours) return
            tasks.removeTaskEventListener(this)
            if (continuation.isActive) continuation.resume(Unit)
          }
        }
      tasks.addTaskEventListener(listener)
      continuation.invokeOnCancellation { tasks.removeTaskEventListener(listener) }
      ours = tasks.startTask(HeadlessJsTaskConfig(TASK, Arguments.createMap(), TIMEOUT_MS))
    }
  }

  companion object {
    private const val TAG = "BankReadWorker"
    private const val WORK = "peace-bank-read"
    /** The name registered in `src/state/bank-background.ts`. */
    private const val TASK = "PeaceBankRead"
    /** Under the ten minutes WorkManager allows a job. */
    private const val TIMEOUT_MS = 8 * 60_000L

    /**
     * Ask Android to read what was just captured.
     *
     * APPENDED, not kept or replaced. Replacing would cut off a reading that is
     * running; keeping would drop a message that arrives during one. The extra
     * jobs of a burst find the store empty and end without starting JavaScript.
     */
    fun enqueue(context: Context) {
      val request =
        OneTimeWorkRequestBuilder<BankReadWorker>()
          .setConstraints(
            Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
          )
          .apply {
            // Before Android 12 an expedited job must show a notification of its own.
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
              setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            }
          }
          .build()
      WorkManager.getInstance(context)
        .enqueueUniqueWork(WORK, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }
  }
}
