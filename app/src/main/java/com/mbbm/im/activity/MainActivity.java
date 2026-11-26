package com.mbbm.im.activity;

import android.content.Intent;
import android.os.Bundle;

import androidx.appcompat.app.AppCompatActivity;
import androidx.fragment.app.Fragment;

import com.google.android.material.bottomnavigation.BottomNavigationView;
import com.mbbm.im.R;
import com.mbbm.im.fragment.ConversationsFragment;
import com.mbbm.im.fragment.ContactsFragment;
import com.mbbm.im.fragment.MeFragment;
import com.mbbm.im.repository.ChatRepository;

public class MainActivity extends AppCompatActivity {
    private ConversationsFragment fConv = new ConversationsFragment();
    private ContactsFragment fContacts = new ContactsFragment();
    private MeFragment fMe = new MeFragment();

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_main);
        // v1.29.0 登录提速：进入主界面即后台登录态预热——建立 SSE 实时连接 + 并行拉一次
        // bootstrap（contacts/groups 与群密钥），幂等、不阻塞 UI。冷启动(已登录直进)与热登录统一在此衔接，
        // 让本进程尽早进入实时收消息状态；本地缓存会话即时渲染，数据就绪后 notifyListeners 自动刷新。
        ChatRepository.get(this).warmupSession();
        BottomNavigationView nav = findViewById(R.id.bottom_nav);
        nav.inflateMenu(R.menu.bottom_nav_menu);
        // 关掉 Material 1.11 默认的紫粉色 active indicator 药丸，让底部与上方页面统一
        nav.setItemActiveIndicatorEnabled(false);
        nav.setOnItemSelectedListener(item -> {
            int id = item.getItemId();
            if (id == R.id.nav_messages) show(fConv);
            else if (id == R.id.nav_contacts) show(fContacts);
            else if (id == R.id.nav_moments) {
                // v1.14.0：朋友圈改为独立 Activity（MomentsActivity），不再内嵌旧 MomentsFragment
                startActivity(new Intent(MainActivity.this, MomentsActivity.class));
                return true;
            } else if (id == R.id.nav_channels) {
                // v1.20.0：加密频道广播入口（独立 Activity）
                startActivity(new Intent(MainActivity.this, ChannelsActivity.class));
                return true;
            } else if (id == R.id.nav_me) show(fMe);
            return true;
        });
        show(fConv);
    }

    private void show(Fragment f) {
        getSupportFragmentManager().beginTransaction()
                .replace(R.id.container, f).commitNowAllowingStateLoss();
    }
}
