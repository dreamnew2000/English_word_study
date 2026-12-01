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

import org.json.JSONArray;
import org.json.JSONObject;

import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {
    private static WeakReference<MainActivity> currentInstance;
    private ActivityResultLauncher<Intent> naverLoginLauncher;
    private String pendingAction = "sync"; // "sync" or "fetch_wordbooks"
    private List<String> pendingSyncWbIds = new ArrayList<>();

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        currentInstance = new WeakReference<>(this);

        naverLoginLauncher = registerForActivityResult(
            new ActivityResultContracts.StartActivityForResult(),
            result -> {
                if (result.getResultCode() == Activity.RESULT_OK) {
                    if ("fetch_wordbooks".equals(pendingAction)) {
                        runFetchWordbooks(false);
                    } else {
                        runNaverSyncMultiple(pendingSyncWbIds, false, false);
                    }
                } else {
                    JSONObject detail = new JSONObject();
                    try {
                        detail.put("ok", false);
                        detail.put("cancelled", true);
                        detail.put("silent", false);
                        detail.put("error", "네이버 로그인이 취소되었습니다.");
                    } catch (Exception ignored) {}
                    if ("fetch_wordbooks".equals(pendingAction)) {
                        dispatchNaverWordbooksEvent(detail);
                    } else {
                        dispatchNaverSyncEvent(detail);
                    }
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
            runNaverSyncMultiple(new ArrayList<>(), false, true);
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

    private void dispatchNaverWordbooksEvent(JSONObject detail) {
        final String json = detail != null ? detail.toString() : "{}";
        runOnUiThread(() -> {
            if (getBridge() != null && getBridge().getWebView() != null) {
                getBridge().getWebView().evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('memora-naver-wordbooks', { detail: " + json + " }));",
                    null
                );
            }
        });
    }

    private void launchNaverLogin(String action, List<String> wbIds) {
        pendingAction = action != null ? action : "sync";
        pendingSyncWbIds = wbIds != null ? new ArrayList<>(wbIds) : new ArrayList<>();
        String firstWbId = pendingSyncWbIds.isEmpty() ? "" : pendingSyncWbIds.get(0);
        runOnUiThread(() -> {
            Intent intent = new Intent(MainActivity.this, NaverLoginActivity.class);
            intent.putExtra(NaverLoginActivity.EXTRA_WB_ID, NaverSyncHelper.resolveWbId(MainActivity.this, firstWbId));
            naverLoginLauncher.launch(intent);
        });
    }

    private void runFetchWordbooks(boolean interactive) {
        if (!NaverSyncHelper.hasLoginCookie()) {
            if (interactive) {
                launchNaverLogin("fetch_wordbooks", new ArrayList<>());
            } else {
                NaverSyncHelper.WordbookListResult r = new NaverSyncHelper.WordbookListResult();
                r.needLogin = true;
                r.error = "네이버 로그인이 필요합니다.";
                dispatchNaverWordbooksEvent(r.toJson(MemoraStore.getSelectedWbIds(this)));
            }
            return;
        }

        NaverSyncHelper.fetchWordbooksAsync(this, result -> {
            if (result.needLogin && interactive) {
                launchNaverLogin("fetch_wordbooks", new ArrayList<>());
                return;
            }
            List<String> selected = MemoraStore.getSelectedWbIds(MainActivity.this);
            if (selected.isEmpty()) {
                selected = new ArrayList<>();
                selected.add(NaverSyncHelper.resolveWbId(MainActivity.this, ""));
            }
            dispatchNaverWordbooksEvent(result.toJson(selected));
        });
    }

    private void runNaverSyncMultiple(List<String> wbIds, boolean interactive, boolean silent) {
        if (!NaverSyncHelper.hasLoginCookie()) {
            if (interactive) {
                launchNaverLogin("sync", wbIds);
            } else if (!silent) {
                NaverSyncHelper.SyncResult r = new NaverSyncHelper.SyncResult();
                r.needLogin = true;
                r.error = "네이버 로그인이 필요합니다.";
                dispatchNaverSyncEvent(r.toJson(false));
            }
            return;
        }

        NaverSyncHelper.syncMultipleAsync(this, wbIds, result -> {
            if (result.needLogin && interactive) {
                launchNaverLogin("sync", wbIds);
                return;
            }
            if (result.ok) {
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
        public String getCachedNaverWordbooks() {
            return NaverSyncHelper.getCachedWordbooksJson(MainActivity.this);
        }

        @JavascriptInterface
        public void fetchNaverWordbooks(boolean interactive) {
            runFetchWordbooks(interactive);
        }

        @JavascriptInterface
        public void openNaverLogin(String wbId) {
            List<String> list = new ArrayList<>();
            if (wbId != null && !wbId.trim().isEmpty()) list.add(wbId.trim());
            launchNaverLogin("sync", list);
        }

        @JavascriptInterface
        public void syncNaverWordbook(String wbId, boolean interactive) {
            List<String> list = new ArrayList<>();
            if (wbId != null && !wbId.trim().isEmpty()) list.add(wbId.trim());
            runNaverSyncMultiple(list, interactive, !interactive);
        }

        @JavascriptInterface
        public void syncNaverWordbooks(String wbIdsJson, boolean interactive) {
            List<String> list = new ArrayList<>();
            try {
                if (wbIdsJson != null && !wbIdsJson.trim().isEmpty()) {
                    JSONArray arr = new JSONArray(wbIdsJson);
                    for (int i = 0; i < arr.length(); i++) {
                        String id = arr.optString(i, "").trim();
                        if (!id.isEmpty()) list.add(id);
                    }
                }
            } catch (Exception ignored) {}
            runNaverSyncMultiple(list, interactive, !interactive);
        }

        @JavascriptInterface
        public void logoutNaver() {
            NaverSyncHelper.clearCookies();
            dispatchUpdateToWeb();
        }
    }
}
