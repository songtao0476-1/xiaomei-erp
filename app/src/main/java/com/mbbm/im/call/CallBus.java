package com.mbbm.im.call;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

/**
 * 通话信令总线：把 SSE 收到的 call-* 事件路由给当前正在进行的 CallActivity。
 * ChatRepository.startRealtime() 收到 call-answer / call-ice / call-reject / call-hangup
 * 时调用 deliver()；CallActivity 在 onCreate 注册、onDestroy 注销。
 */
public class CallBus {

    private static CallBus inst;

    public static synchronized CallBus get() {
        if (inst == null) inst = new CallBus();
        return inst;
    }

    private WeakReference<CallActivity> active;

    public void register(CallActivity a) {
        active = new WeakReference<>(a);
    }

    public void unregister(CallActivity a) {
        if (active != null && active.get() == a) active = null;
    }

    public boolean isActive() {
        return active != null && active.get() != null;
    }

    /** 供 ChatRepository 转发 1:1 通话信令（call-answer / call-ice / call-reject / call-hangup）。 */
    public void deliver(String event, JSONObject data) {
        CallActivity a = active == null ? null : active.get();
        if (a != null) a.onSignaling(event, data);
    }
}
