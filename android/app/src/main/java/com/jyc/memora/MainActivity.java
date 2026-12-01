package com.jyc.memora;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;

import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

public class MainActivity extends BridgeActivity {
    private static WeakReference<MainActivity> currentInstance;
    private ActivityResultLauncher<Intent> naverLoginLauncher;
    private String pendingSyncWbId = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        currentInstance = new WeakReference<>(this);

        naverLoginLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (result.getResultCode() == Activity.RESULT_OK) {
                    runNaverSync(pendingSyncWbId, false, false);
                } else {
                    JSONObject detail = new JSONObject();
                    try {
                        detail.put("ok", false);
                        detail.put("cancelled", true);
                        detail.put("silent", false);
                        detail.put("error", "네이버 로그인이 취소되었습니다.");
                    } catch (Exception ignored) {}
                    dispatchNaverSyncEvent(detail);
                }
            }
        );

        MemoraStore.loadState(this);
        super.onCreate(savedInstanceState);
        MemoraWidgetProvider.updateAllWidgets(this);
    }

    @SuppressLint("JavascriptInterface")
    @Override
    protected void load() {
        // Attach JavascriptInterface BEFORE super.load() calls webView.loadUrl()
        WebView wv = findViewById(com.getcapacitor.android.R.id.webview);
        if (wv != null) {
            wv.addJavascriptInterface(new MemoraJsBridge(), "MemoraNative");
        }
        bridgeBuilder.addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView webView) {
                dispatchUpdateToWeb();
            }
        });
        super.load();
    }

    @Override
    public void onResume() {
        super.onResume();
        currentInstance = new WeakReference<>(this);
        dispatchUpdateToWeb();
        MemoraWidgetProvider.updateAllWidgets(this);

        if (NaverSyncHelper.shouldAutoSyncOnResume(this)) {
            runNaverSync("", false, true);
        }
    }

    public static void notifyWebIfRunning() {
        MainActivity act = currentInstance != null ? currentInstance.get() : null;
        if (act != null) {
            act.dispatchUpdateToWeb();
        }
    }

    private void dispatchUpdateToWeb() {
        runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('memora-native-updated'));",
                    null
                );
            }
        });
    }

    private void dispatchNaverSyncEvent(JSONObject detail) {
        final String json = detail != null ? detail.toString() : "{}";
        runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('memora-naver-sync', { detail: " + json + " }));",
                    null
                );
            }
        });
    }

    private void launchNaverLogin(String wbId) {
        pendingSyncWbId = wbId != null ? wbId : "";
        runOnUiThread(() -> {
            Intent intent = new Intent(MainActivity.this, NaverLoginActivity.class);
            intent.putExtra(NaverLoginActivity.EXTRA_WB_ID, NaverSyncHelper.resolveWbId(MainActivity.this, wbId));
            naverLoginLauncher.launch(intent);
        });
    }

    private void runNaverSync(String wbId, boolean interactive, boolean silent) {
        if (!NaverSyncHelper.hasLoginCookie()) {
            if (interactive) {
                launchNaverLogin(wbId);
            } else if (!silent) {
                NaverSyncHelper.SyncResult r = new NaverSyncHelper.SyncResult();
                r.needLogin = true;
                r.error = "네이버 로그인이 필요합니다.";
                dispatchNaverSyncEvent(r.toJson(false));
            }
            return;
        }

        NaverSyncHelper.syncAsync(this, wbId, result -> {
            if (result.needLogin && interactive) {
                launchNaverLogin(wbId);
                return;
            }
            if (result.ok && (result.added > 0 || result.updated > 0)) {
                dispatchUpdateToWeb();
            }
            dispatchNaverSyncEvent(result.toJson(silent));
        });
    }

    public class MemoraJsBridge {
        @JavascriptInterface
        public void syncState(String json) {
            MemoraStore.saveStateFromWeb(MainActivity.this, json);
            MemoraWidgetProvider.updateAllWidgets(MainActivity.this);
        }

        @JavascriptInterface
        public String pullState() {
            return MemoraStore.getRawStateJson(MainActivity.this);
        }

        @JavascriptInterface
        public void speak(String text, float rate) {
            MemoraTtsHelper.speak(MainActivity.this, text, rate);
        }

        @JavascriptInterface
        public void stopSpeak() {
            MemoraTtsHelper.stop();
        }

        @JavascriptInterface
        public void refreshWidget() {
            MemoraWidgetProvider.updateAllWidgets(MainActivity.this);
        }

        @JavascriptInterface
        public boolean requestPinWidget() {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                AppWidgetManager mgr = getSystemService(AppWidgetManager.class);
                ComponentName cn = new ComponentName(MainActivity.this, MemoraWidgetProvider.class);
                if (mgr != null && mgr.isRequestPinAppWidgetSupported()) {
                    return mgr.requestPinAppWidget(cn, null, null);
                }
            }
            return false;
        }

        @JavascriptInterface
        public boolean isNaverLoggedIn() {
            return NaverSyncHelper.hasLoginCookie();
        }

        @JavascriptInterface
        public long getLastNaverSyncAt() {
            return NaverSyncHelper.getLastSyncAt(MainActivity.this);
        }

        @JavascriptInterface
        public void openNaverLogin(String wbId) {
            launchNaverLogin(wbId);
        }

        @JavascriptInterface
        public void syncNaverWordbook(String wbId, boolean interactive) {
            runNaverSync(wbId, interactive, !interactive);
        }

        @JavascriptInterface
        public void logoutNaver() {
            NaverSyncHelper.clearCookies();
            dispatchUpdateToWeb();
        }
    }
}
