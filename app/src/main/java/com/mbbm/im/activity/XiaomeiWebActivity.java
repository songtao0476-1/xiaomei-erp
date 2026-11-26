package com.mbbm.im.activity;

import android.os.Bundle;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.appcompat.app.AppCompatActivity;

import com.mbbm.im.R;

/**
 * 小莓 AI 入口：用 WebView 加载小莓 AI 网页（Cloudflare Workers）。
 * 正式域名 https://xiaomei.mbbm.asia ；未绑自定义域名时回退 workers.dev。
 */
public class XiaomeiWebActivity extends AppCompatActivity {
    private WebView webView;
    private static final String XIAOMEI_URL = "https://xiaomei.mbbm.asia";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_xiaomei_web);

        webView = findViewById(R.id.web_xiaomei);
        WebSettings ws = webView.getSettings();
        ws.setJavaScriptEnabled(true);
        ws.setDomStorageEnabled(true);
        ws.setLoadWithOverviewMode(true);
        ws.setUseWideViewPort(true);
        ws.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        webView.setWebViewClient(new WebViewClient());
        webView.loadUrl(XIAOMEI_URL);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
