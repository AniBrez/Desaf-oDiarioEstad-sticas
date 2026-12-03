package app.wheremyeurosgo

import android.app.Application
import android.content.Context
import app.wheremyeurosgo.data.AppDatabase
import app.wheremyeurosgo.data.AppSettings
import app.wheremyeurosgo.data.Repository
import app.wheremyeurosgo.update.Updater
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class AppContainer(context: Context) {
    val database: AppDatabase = AppDatabase.open(context)
    val settings = AppSettings(context)
    val repository = Repository(database, settings)
    val updater = Updater(context, settings)
}

class WhereMyEurosGoApp : Application() {
    val container: AppContainer by lazy { AppContainer(this) }

    override fun onCreate() {
        super.onCreate()
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch { container.repository.ensureDefaults() }
    }
}
