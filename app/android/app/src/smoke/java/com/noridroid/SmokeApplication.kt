package com.noridroid

import android.app.Application
import android.content.pm.ApplicationInfo
import android.webkit.WebView

/** Present only in the isolated smoke variant. */
internal class SmokeApplication : Application(), FeedTransportProvider {
    override fun feedTransport(ledger: UsageLedger) = FeedTransport(connect = ::SmokeFeedResponse, ledger = ledger)

    override fun onCreate() {
        super.onCreate()
        if (packageName == "com.noridroid.smoke" && applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
    }
}
