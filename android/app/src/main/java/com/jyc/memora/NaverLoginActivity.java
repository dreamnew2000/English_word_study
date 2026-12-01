package com.jyc.memora;

import android.annotation.SuppressLint;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Typeface;
import android.os.Build;
import android.os.Bundle;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import java.net.URLEncoder;

/**
 * In-app Naver login screen so the Android app can directly sync the user's Naver Wordbook
 * in real time using the session cookies stored locally in Android's CookieManager.
 */
public class NaverLoginActivity extends AppCompatActivity {
    public static final String EXTRA_WB_ID = "wbId";

    private WebView webView;
    private ProgressBar progressBar;
    private Button doneBtn;
    private boolean finishedWithSuccess = false;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        String wbId = getIntent().getStringExtra(EXTRA_WB_ID);
        if (wbId == null || wbId.trim().isEmpty()) {
            wbId = NaverSyncHelper.DEFAULT_WB_ID;
        }

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.parseColor("#0B0D1A"));
        root.setFitsSystemWindows(true);

        // Top Bar
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(Color.parseColor("#12152B"));
        int padH = dp(12);
        int padV = dp(10);
        topBar.setPadding(padH, padV, padH, padV);

        Button closeBtn = new Button(this);
        closeBtn.setText("닫기");
        closeBtn.setTextColor(Color.parseColor("#DDE2FF"));
        closeBtn.setBackgroundColor(Color.TRANSPARENT);
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        closeBtn.setOnClickListener(v -> {
            setResult(RESULT_CANCELED);
            finish();
        });

        TextView title = new TextView(this);
        title.setText("🔐 네이버 단어장 로그인");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        title.setTypeface(null, Typeface.BOLD);
        title.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
            0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f
        );
        title.setLayoutParams(titleLp);

        doneBtn = new Button(this);
        doneBtn.setText("완료 ✓");
        doneBtn.setTextColor(Color.parseColor("#88F0FF"));
        doneBtn.setBackgroundColor(Color.TRANSPARENT);
        doneBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        doneBtn.setTypeface(null, Typeface.BOLD);
        doneBtn.setOnClickListener(v -> {
            CookieManager.getInstance().flush();
            if (NaverSyncHelper.hasLoginCookie()) {
                completeSuccess();
            } else {
                Toast.makeText(this, "먼저 네이버에 로그인해 주세요.", Toast.LENGTH_SHORT).show();
            }
        });

        topBar.addView(closeBtn);
        topBar.addView(title);
        topBar.addView(doneBtn);
        root.addView(topBar, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT
        ));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setIndeterminate(false);
        progressBar.setMax(100);
        progressBar.setVisibility(View.GONE);
        root.addView(progressBar, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, dp(3)
        ));

        webView = new WebView(this);
        root.addView(webView, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f
        ));

        setContentView(root);

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cm.setAcceptThirdPartyCookies(webView, true);
        }

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress < 100) {
                    progressBar.setVisibility(View.VISIBLE);
                    progressBar.setProgress(newProgress);
                } else {
                    progressBar.setVisibility(View.GONE);
                }
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleUrl(view, request.getUrl().toString());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return handleUrl(view, url);
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                super.onPageStarted(view, url, favicon);
                checkLoginCompleted(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                CookieManager.getInstance().flush();
                checkLoginCompleted(url);
            }
        });

        String targetWbUrl = "https://learn.dict.naver.com/wordbook/enkodict/#/my/cards?wbId="
            + wbId + "&qt=0&st=0&tab=list";
        String loginUrl;
        try {
            loginUrl = "https://nid.naver.com/nidlogin.login?mode=form&url="
                + URLEncoder.encode(targetWbUrl, "UTF-8");
        } catch (Exception e) {
            loginUrl = "https://nid.naver.com/nidlogin.login";
        }
        webView.loadUrl(loginUrl);
    }

    private boolean handleUrl(WebView view, String url) {
        if (url == null) return false;
        if (url.startsWith("http://") || url.startsWith("https://")) {
            checkLoginCompleted(url);
            return false;
        }
        if (url.startsWith("intent://")) {
            try {
                Intent intent = Intent.parseUri(url, Intent.URI_INTENT_SCHEME);
                if (intent != null) {
                    if (intent.resolveActivity(getPackageManager()) != null) {
                        startActivity(intent);
                        return true;
                    }
                    String fallback = intent.getStringExtra("browser_fallback_url");
                    if (fallback != null && !fallback.isEmpty()) {
                        view.loadUrl(fallback);
                        return true;
                    }
                }
            } catch (Exception ignored) {}
            return true;
        }
        return true;
    }

    private void checkLoginCompleted(String url) {
        if (finishedWithSuccess || url == null) return;
        if (!NaverSyncHelper.hasLoginCookie()) return;

        doneBtn.setTextColor(Color.parseColor("#6CF5A8"));

        // Finish automatically once redirected away from nid.naver.com login/2FA flow
        String lower = url.toLowerCase();
        boolean leftLoginHost = !lower.contains("nid.naver.com");
        boolean onWordbookOrMain = lower.contains("learn.dict.naver.com")
            || lower.contains("dict.naver.com")
            || lower.contains("m.naver.com")
            || lower.contains("www.naver.com");

        if (leftLoginHost && onWordbookOrMain) {
            completeSuccess();
        }
    }

    private void completeSuccess() {
        if (finishedWithSuccess) return;
        finishedWithSuccess = true;
        CookieManager.getInstance().flush();
        setResult(RESULT_OK);
        finish();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private int dp(int v) {
        return Math.round(TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()
        ));
    }
}
