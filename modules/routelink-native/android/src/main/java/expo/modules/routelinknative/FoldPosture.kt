package expo.modules.routelinknative

import android.app.Activity
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/**
 * The fold of a foldable or dual-screen phone (Jetpack WindowManager), for layouts that keep content off the
 * hinge and for tabletop mode. Reports one feature: its state, orientation, whether it splits the window in
 * two, and its bounds in dp relative to the window. Phones and tablets without one report state "none".
 */
class FoldPosture(private val emit: (Map<String, Any?>) -> Unit) {
  private var job: Job? = null

  @Volatile
  var latest: Map<String, Any?> = NONE
    private set

  fun start(activity: Activity, scope: CoroutineScope) {
    if (job?.isActive == true) return
    val density = activity.resources.displayMetrics.density
    job = scope.launch {
      WindowInfoTracker.getOrCreate(activity).windowLayoutInfo(activity).collect { info ->
        latest = describe(info, density)
        emit(latest)
      }
    }
  }

  fun stop() {
    job?.cancel()
    job = null
  }

  companion object {
    val NONE: Map<String, Any?> = mapOf("state" to "none", "orientation" to null, "separating" to false, "hinge" to null)

    fun describe(info: WindowLayoutInfo, density: Float): Map<String, Any?> {
      val fold = info.displayFeatures.filterIsInstance<FoldingFeature>().firstOrNull() ?: return NONE
      val b = fold.bounds
      return mapOf(
        "state" to if (fold.state == FoldingFeature.State.HALF_OPENED) "halfOpened" else "flat",
        "orientation" to if (fold.orientation == FoldingFeature.Orientation.HORIZONTAL) "horizontal" else "vertical",
        "separating" to fold.isSeparating,
        "hinge" to mapOf(
          "x" to b.left / density,
          "y" to b.top / density,
          "width" to b.width() / density,
          "height" to b.height() / density,
        ),
      )
    }
  }
}
