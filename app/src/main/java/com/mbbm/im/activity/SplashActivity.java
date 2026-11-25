package com.mbbm.im.activity;

import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;

import androidx.appcompat.app.AppCompatActivity;

import com.mbbm.im.MBBMImApp;
import com.mbbm.im.R;
import com.mbbm.im.util.Pref;

public class SplashActivity extends AppCompatActivity {
    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_splash);
        String token = Pref.get(this, Pref.K_TOKEN, "");
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            Class<?> next = token.isEmpty() ? LoginActivity.class : MainActivity.class;
            startActivity(new Intent(this, next));
            finish();
        }, 380); // v1.29.0：品牌闪屏压缩至约 380ms；实时连接/bootstrap 交由 MainActivity warmupSession 后台预热，启动不再拖沓
    }
}
