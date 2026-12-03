package app.wheremyeurosgo

import android.content.Intent
import android.net.Uri
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.core.content.IntentCompat
import app.wheremyeurosgo.notify.Notifier
import app.wheremyeurosgo.ui.AppRoot
import app.wheremyeurosgo.ui.MainViewModel
import app.wheremyeurosgo.ui.theme.AppTheme

class MainActivity : ComponentActivity() {
    private val vm: MainViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        // A file shared or opened into the app is imported once, not again after rotation.
        // (The same goes for a tapped budget notification.)
        if (savedInstanceState == null) importFrom(intent)
        setContent { AppTheme { AppRoot(vm) } }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        importFrom(intent)
    }

    private fun importFrom(intent: Intent?) {
        if (intent?.getStringExtra(Notifier.EXTRA_OPEN) == Notifier.OPEN_BUDGETS) vm.openBudgets.value = true
        when (intent?.action) {
            Intent.ACTION_SEND -> {
                val stream = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                val text = intent.getStringExtra(Intent.EXTRA_TEXT)
                when {
                    stream != null -> vm.importFrom(listOf(stream))
                    !text.isNullOrBlank() -> vm.importText(text)
                }
            }
            // Several files shared at once, for example a few months of downloads.
            Intent.ACTION_SEND_MULTIPLE -> {
                val streams = IntentCompat.getParcelableArrayListExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                if (!streams.isNullOrEmpty()) vm.importFrom(streams)
            }
            Intent.ACTION_VIEW -> intent.data?.let { vm.importFrom(listOf(it)) }
        }
    }
}
