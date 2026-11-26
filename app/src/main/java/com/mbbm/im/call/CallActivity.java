package com.mbbm.im.call;

import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.GridLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;

import com.mbbm.im.R;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.util.Pref;

import org.java_websocket.client.WebSocketClient;
import org.java_websocket.handshake.ServerHandshake;
import org.json.JSONArray;
import org.json.JSONObject;
import org.webrtc.AudioSource;
import org.webrtc.AudioTrack;
import org.webrtc.Camera1Enumerator;
import org.webrtc.DataChannel;
import org.webrtc.DefaultVideoDecoderFactory;
import org.webrtc.DefaultVideoEncoderFactory;
import org.webrtc.EglBase;
import org.webrtc.IceCandidate;
import org.webrtc.MediaConstraints;
import org.webrtc.MediaStream;
import org.webrtc.PeerConnection;
import org.webrtc.PeerConnectionFactory;
import org.webrtc.RtpReceiver;
import org.webrtc.RtpSender;
import org.webrtc.RtpTransceiver;
import org.webrtc.SdpObserver;
import org.webrtc.SessionDescription;
import org.webrtc.SurfaceTextureHelper;
import org.webrtc.SurfaceViewRenderer;
import org.webrtc.VideoCapturer;
import org.webrtc.VideoSource;
import org.webrtc.VideoTrack;
import org.webrtc.MediaStreamTrack;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * MBBM 通话页：1:1（SSE 信令，与 Web 端 /api/call 完全一致）+ 群通话（连 MBBM-SFU 中转，不限人数）。
 * 媒体经 DTLS-SRTP 端到端加密，服务器只转发 SDP/ICE，不碰明文。红线：只增不改。
 */
public class CallActivity extends AppCompatActivity {

    private static final String TAG = "MBBM-Call";

    private String mode;          // "direct" | "group"
    private String peer;          // 1:1 对方 PIN；群为群 ID（room）
    private String media;         // "audio" | "video"
    private String role;          // "caller" | "callee"
    private String callId;
    private String myPin;
    private String myToken;
    private boolean isVideo;

    private EglBase eglBase;
    private PeerConnectionFactory factory;
    private PeerConnection pc;
    private AudioSource audioSource;
    private AudioTrack localAudio;
    private VideoSource videoSource;
    private VideoCapturer capturer;
    private SurfaceTextureHelper surfaceTextureHelper;
    private VideoTrack localVideo;
    private MediaStream localMs;

    private SurfaceViewRenderer localView;
    private SurfaceViewRenderer remoteView;
    private SurfaceViewRenderer screenView;
    private GridLayout gridRemote;
    private TextView tvPeer, tvStatus, btnMute, btnCam, btnScreen, btnHangup, avatarCircle;
    private View audioAvatar;
    private final Map<String, Tile> tiles = new HashMap<>();
    private final Set<String> sinked = new HashSet<>();
    private final List<IceCandidate> pendingIce = new ArrayList<>();
    private boolean remoteSet = false;
    private boolean answered = false;
    private boolean ended = false;
    private boolean micOn = true;
    private boolean camOn = true;

    // 屏幕共享（群通话）：采集在 ScreenShareService 内运行，轨道在本地 PC 上挂载
    private VideoTrack screenTrack;
    private MediaStream screenMs;
    private RtpSender screenSender;
    private String screenStreamId;
    private boolean sharingScreen = false;
    private boolean isScreenViewInit = false;
    private boolean screenViewAttached = false;
    private static final int REQ_SCREEN = 2001;

    private WebSocketClient ws;
    private final Handler ui = new Handler(Looper.getMainLooper());

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_call);

        Intent it = getIntent();
        mode = it.getStringExtra("mode");
        peer = it.getStringExtra("peer");
        media = it.getStringExtra("media");
        role = it.getStringExtra("role");
        callId = it.getStringExtra("callId");
        if (callId == null && "caller".equals(role)) {
            callId = UUID.randomUUID().toString().replace("-", "");
        }
        if ("caller".equals(role)) answered = true; // 主叫方挂断走 hangup
        isVideo = "video".equals(media);
        myPin = Pref.get(this, Pref.K_PIN, "");
        myToken = Pref.get(this, Pref.K_TOKEN, "");

        tvPeer = findViewById(R.id.tv_peer);
        tvStatus = findViewById(R.id.tv_status);
        btnMute = findViewById(R.id.btn_mute);
        btnCam = findViewById(R.id.btn_cam);
        btnScreen = findViewById(R.id.btn_screen);
        btnHangup = findViewById(R.id.btn_hangup);
        audioAvatar = findViewById(R.id.audio_avatar);
        avatarCircle = findViewById(R.id.avatar_circle);
        gridRemote = findViewById(R.id.grid_remote);
        screenView = findViewById(R.id.screen_view);

        tvPeer.setText(peer);
        btnHangup.setOnClickListener(v -> endCall());
        btnMute.setOnClickListener(v -> toggleMute());
        btnCam.setOnClickListener(v -> toggleCam());
        btnScreen.setOnClickListener(v -> toggleScreenShare());

        CallBus.get().register(this);

        String[] perms = isVideo
                ? new String[]{Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA}
                : new String[]{Manifest.permission.RECORD_AUDIO};
        boolean ok = true;
        for (String p : perms) {
            if (ContextCompat.checkSelfPermission(this, p) != PackageManager.PERMISSION_GRANTED) ok = false;
        }
        if (ok) begin();
        else ActivityCompat.requestPermissions(this, perms, 101);
    }

    @Override
    public void onRequestPermissionsResult(int req, @NonNull String[] perms, @NonNull int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        if (req == 101) {
            boolean ok = res.length > 0;
            for (int r : res) if (r != PackageManager.PERMISSION_GRANTED) ok = false;
            if (ok) begin();
            else {
                Toast.makeText(this, "需要麦克风/相机权限才能通话", Toast.LENGTH_SHORT).show();
                finish();
            }
        }
    }

    // ---------------- 初始化 ----------------

    private void begin() {
        initFactory();
        if (isVideo) setupLocalVideo(!("group".equals(mode))); // 群：本地视频进网格，不显示 PIP
        CallConfig.refreshCfTurn(this); // 后台拉取 Cloudflare TURN 短期凭证，信令协商期间预热缓存
        createPC();
        addLocalTracks();

        if ("group".equals(mode)) {
            gridRemote.setVisibility(View.VISIBLE);
            if (isVideo) btnScreen.setVisibility(View.VISIBLE);
            tvStatus.setText("群通话连接中…");
            ensureTile(myPin);                 // 本地 tile
            if (localVideo != null) tiles.get(myPin).attachVideo(localVideo);
            updateGroupCount();
            connectWs();
        } else {
            if (isVideo) {
                btnCam.setVisibility(View.VISIBLE);
                audioAvatar.setVisibility(View.GONE);
            } else {
                btnCam.setVisibility(View.GONE);
                audioAvatar.setVisibility(View.VISIBLE);
                if (avatarCircle != null && peer != null && !peer.isEmpty())
                    avatarCircle.setText(peer.substring(0, Math.min(2, peer.length())));
            }
            tvStatus.setText("caller".equals(role) ? "等待对方接听…" : "来电");
            if ("caller".equals(role)) {
                createOfferAndSet(() -> postCallBg("invite", pc.getLocalDescription().description, peer));
            } else {
                String offerSdp = getIntent().getStringExtra("sdp");
                if (offerSdp == null || offerSdp.isEmpty()) {
                    Toast.makeText(this, "无效来电", Toast.LENGTH_SHORT).show();
                    finish();
                    return;
                }
                pc.setRemoteDescription(new SdpObserverAdapter() {
                    @Override
                    public void onSetSuccess() {
                        remoteSet = true;
                        flushPendingIce();
                        createAnswerAndSet(() -> {
                            answered = true;
                            postCallBg("answer", pc.getLocalDescription().description, peer);
                        });
                    }
                }, new SessionDescription(SessionDescription.Type.OFFER, offerSdp));
            }
        }
    }

    private void initFactory() {
        if (factory != null) return;
        eglBase = EglBase.create();
        PeerConnectionFactory.initialize(
                PeerConnectionFactory.InitializationOptions.builder(getApplicationContext())
                        .createInitializationOptions());
        factory = PeerConnectionFactory.builder()
                .setVideoEncoderFactory(new DefaultVideoEncoderFactory(eglBase.getEglBaseContext(), true, true))
                .setVideoDecoderFactory(new DefaultVideoDecoderFactory(eglBase.getEglBaseContext()))
                .createPeerConnectionFactory();
    }

    private void setupLocalVideo(boolean showPip) {
        videoSource = factory.createVideoSource(false);
        surfaceTextureHelper = SurfaceTextureHelper.create("CaptureThread", eglBase.getEglBaseContext());
        capturer = createCameraCapturer();
        if (capturer != null) {
            capturer.initialize(surfaceTextureHelper, getApplicationContext(), videoSource.getCapturerObserver());
            try {
                capturer.startCapture(1280, 720, 30);
            } catch (Exception e) {
                Log.w(TAG, "startCapture " + e.getMessage());
            }
        }
        localVideo = factory.createVideoTrack("localv0", videoSource);
        localVideo.setEnabled(true);
        if (showPip) {
            localView = findViewById(R.id.local_view);
            localView.init(eglBase.getEglBaseContext(), null);
            localView.setMirror(true);
            localVideo.addSink(localView);
            localView.setVisibility(View.VISIBLE);
        }
    }

    private VideoCapturer createCameraCapturer() {
        Camera1Enumerator enumerator = new Camera1Enumerator(false);
        for (String d : enumerator.getDeviceNames()) {
            if (enumerator.isFrontFacing(d)) {
                VideoCapturer c = enumerator.createCapturer(d, null);
                if (c != null) return c;
            }
        }
        for (String d : enumerator.getDeviceNames()) {
            VideoCapturer c = enumerator.createCapturer(d, null);
            if (c != null) return c;
        }
        return null;
    }

    private void createPC() {
        if (pc != null) return;
        PeerConnection.RTCConfiguration cfg =
                new PeerConnection.RTCConfiguration(CallConfig.getIceServers(this));
        cfg.continualGatheringPolicy = PeerConnection.ContinualGatheringPolicy.GATHER_CONTINUALLY;
        pc = factory.createPeerConnection(cfg, pcObserver);
    }

    private void addLocalTracks() {
        if (pc == null || localMs != null) return;
        localMs = factory.createLocalMediaStream("local");
        audioSource = factory.createAudioSource(new MediaConstraints());
        localAudio = factory.createAudioTrack("locala0", audioSource);
        localAudio.setEnabled(true);
        localMs.addTrack(localAudio);
        if (localVideo != null) localMs.addTrack(localVideo);
        List<String> ids = Collections.singletonList("local");
        if (localAudio != null) pc.addTrack(localAudio, ids);
        if (localVideo != null) pc.addTrack(localVideo, ids);
    }

    private final PeerConnection.Observer pcObserver = new PeerConnection.Observer() {
        @Override
        public void onSignalingChange(PeerConnection.SignalingState s) {
        }

        @Override
        public void onIceConnectionChange(PeerConnection.IceConnectionState s) {
            if (s == PeerConnection.IceConnectionState.CONNECTED) ui.post(() -> onConnected());
            else if (s == PeerConnection.IceConnectionState.FAILED) ui.post(() -> onFailed());
        }

        @Override
        public void onIceConnectionReceivingChange(boolean b) {
        }

        @Override
        public void onIceGatheringChange(PeerConnection.IceGatheringState s) {
        }

        @Override
        public void onAddStream(MediaStream stream) {
        }

        @Override
        public void onAddTrack(RtpReceiver receiver, MediaStream[] streams) {
            if (streams == null || streams.length == 0) return;
            final MediaStream ms = streams[0];
            MediaStreamTrack t = receiver.track();
            if (t == null) return;
            final String sid = ms.getId();
            final MediaStreamTrack ft = t;
            ui.post(() -> onRemoteTrack(sid, ft));
        }

        @Override
        public void onRemoveStream(MediaStream stream) {
        }

        @Override
        public void onDataChannel(DataChannel dc) {
        }

        @Override
        public void onIceCandidate(IceCandidate c) {
            onLocalIce(c);
        }

        @Override
        public void onIceCandidatesRemoved(IceCandidate[] candidates) {
        }

        @Override
        public void onRenegotiationNeeded() {
        }

        @Override
        public void onConnectionChange(PeerConnection.PeerConnectionState s) {
        }
    };

    // ---------------- 远端媒体 ----------------

    // 远端媒体统一由 onAddTrack(Receiver, MediaStream[]) -> onRemoteTrack 处理
    // （Unified Plan 下 MediaStream 的 tracks 列表常为空，须取 transceiver/receiver 的 track）

    private void onRemoteTrack(String sid, MediaStreamTrack t) {
        if (!"video".equals(t.kind())) return;
        // 屏幕共享下行流 id 形如 "screen:<PIN>"，单独大窗显示
        if (sid != null && sid.startsWith("screen:")) {
            attachScreenView(sid, (VideoTrack) t);
        } else {
            attachRemoteVideo(sid, (VideoTrack) t);
        }
    }

    private void attachScreenView(String streamId, VideoTrack vt) {
        if (screenView == null) {
            screenView = findViewById(R.id.screen_view);
        }
        if (screenView != null) {
            if (!isScreenViewInit) {
                screenView.init(eglBase.getEglBaseContext(), null);
                isScreenViewInit = true;
            }
            if (!screenViewAttached) {
                vt.addSink(screenView);
                screenViewAttached = true;
            }
            screenView.setVisibility(View.VISIBLE);
            gridRemote.setVisibility(View.GONE);
        }
        tvStatus.setText("对方正在共享屏幕");
    }

    private void hideScreenView(String pin) {
        // pin 为空或匹配当前屏幕流时收起大窗（群网格恢复）
        if (screenView != null && isScreenViewInit) {
            try {
                screenView.setVisibility(View.GONE);
            } catch (Exception ignored) {
            }
        }
        screenViewAttached = false;
        if ("group".equals(mode) && gridRemote != null) gridRemote.setVisibility(View.VISIBLE);
        updateGroupCount();
    }

    private void attachRemoteVideo(String streamId, VideoTrack vt) {
        if (sinked.contains(streamId)) return;
        sinked.add(streamId);
        if ("direct".equals(mode)) {
            if (remoteView == null) {
                remoteView = findViewById(R.id.remote_view);
                remoteView.init(eglBase.getEglBaseContext(), null);
            }
            remoteView.setVisibility(View.VISIBLE);
            audioAvatar.setVisibility(View.GONE);
            vt.addSink(remoteView);
        } else {
            Tile t = ensureTile(streamId);
            t.attachVideo(vt);
            updateGroupCount();
        }
    }

    private void onConnected() {
        if ("direct".equals(mode)) tvStatus.setText("通话中");
    }

    private void onFailed() {
        if ("direct".equals(mode) && !ended) {
            Toast.makeText(this, "连接失败", Toast.LENGTH_SHORT).show();
            endCall();
        }
    }

    // ---------------- 群网格 ----------------

    private static class Tile {
        String pin;
        FrameLayout root;
        SurfaceViewRenderer view;
        TextView label;
        EglBase eglBase;
        boolean videoAttached;

        void attachVideo(VideoTrack vt) {
            if (videoAttached) {
                vt.addSink(view); // 重协商时复用
                return;
            }
            videoAttached = true;
            if (view == null) {
                view = new SurfaceViewRenderer(root.getContext());
                view.init(eglBase.getEglBaseContext(), null);
                root.addView(view, 0);
                if (label != null) {
                    root.removeView(label);
                    root.addView(label);
                }
            }
            vt.addSink(view);
        }
    }

    private Tile ensureTile(String pin) {
        Tile t = tiles.get(pin);
        if (t != null) return t;
        t = new Tile();
        t.eglBase = eglBase;
        t.pin = pin;
        FrameLayout fl = new FrameLayout(this);
        GridLayout.LayoutParams glp = new GridLayout.LayoutParams();
        glp.setMargins(8, 8, 8, 8);
        fl.setLayoutParams(glp);
        TextView label = new TextView(this);
        label.setText(pin);
        label.setTextColor(0xFFFFFFFF);
        label.setTextSize(12);
        label.setGravity(Gravity.CENTER);
        label.setPadding(6, 6, 6, 6);
        label.setBackgroundColor(0x66000000);
        fl.addView(label);
        t.root = fl;
        t.label = label;
        tiles.put(pin, t);
        gridRemote.addView(fl);
        relayoutGrid();
        gridRemote.post(() -> relayoutGrid());
        return t;
    }

    private void removeTile(String pin) {
        Tile t = tiles.remove(pin);
        if (t != null) {
            if (t.view != null) t.view.release();
            gridRemote.removeView(t.root);
            relayoutGrid();
            updateGroupCount();
        }
    }

    private void relayoutGrid() {
        int n = tiles.size();
        if (n == 0) return;
        int cols = n <= 1 ? 1 : (n <= 4 ? 2 : 3);
        gridRemote.setColumnCount(cols);
        int gw = gridRemote.getWidth();
        if (gw <= 0) gw = getResources().getDisplayMetrics().widthPixels - 32;
        int size = (gw - 16 * (cols + 1)) / cols;
        for (Tile t : tiles.values()) {
            ViewGroup.LayoutParams lp = t.root.getLayoutParams();
            lp.width = size;
            lp.height = size;
            t.root.setLayoutParams(lp);
        }
    }

    private void updateGroupCount() {
        tvStatus.setText("群通话 · " + tiles.size() + " 人 · SFU" + (isVideo ? " · 视频" : " · 语音"));
    }

    // ---------------- 群 SFU WebSocket ----------------

    private void connectWs() {
        String url;
        try {
            url = CallConfig.getSfuUrl(this)
                    + "?room=" + java.net.URLEncoder.encode(peer, "UTF-8")
                    + "&pin=" + java.net.URLEncoder.encode(myPin, "UTF-8")
                    + "&token=" + java.net.URLEncoder.encode(myToken, "UTF-8")
                    + "&media=" + (isVideo ? "video" : "audio");
            ws = new WebSocketClient(new URI(url)) {
                @Override
                public void onOpen(ServerHandshake h) {
                    try {
                        JSONObject j = new JSONObject();
                        j.put("type", "join");
                        j.put("room", peer);
                        j.put("pin", myPin);
                        j.put("token", myToken);
                        j.put("media", isVideo ? "video" : "audio");
                        send(j.toString());
                    } catch (Exception e) {
                        Log.w(TAG, "join " + e.getMessage());
                    }
                }

                @Override
                public void onMessage(String msg) {
                    handleSfuMessage(msg);
                }

                @Override
                public void onClose(int code, String reason, boolean remote) {
                    ui.post(() -> {
                        if (!ended) {
                            Toast.makeText(CallActivity.this, "SFU 连接关闭", Toast.LENGTH_SHORT).show();
                            endCall();
                        }
                    });
                }

                @Override
                public void onError(Exception ex) {
                    Log.w(TAG, "ws err " + (ex != null ? ex.getMessage() : ""));
                }
            };
            ws.connect();
        } catch (Exception e) {
            Log.w(TAG, "ws url " + e.getMessage());
            Toast.makeText(this, "SFU 地址错误", Toast.LENGTH_SHORT).show();
        }
    }

    private void handleSfuMessage(String msg) {
        try {
            JSONObject d = new JSONObject(msg);
            String type = d.optString("type", "");
            switch (type) {
                case "joined":
                    ui.post(() -> {
                        if (pc == null) createPC();
                        addLocalTracks();
                        JSONArray parts = d.optJSONArray("participants");
                        if (parts != null)
                            for (int i = 0; i < parts.length(); i++) ensureTile(parts.optString(i));
                        updateGroupCount();
                        tvStatus.setText("群通话连接中…");
                        createOfferAndSet(() -> {
                            if (ws != null && ws.isOpen()) ws.send(mySdpJson("offer"));
                        });
                    });
                    break;
                case "answer": {
                    final String sdp = d.optString("sdp", "");
                    if (!sdp.isEmpty() && pc != null) {
                        pc.setRemoteDescription(new SdpObserverAdapter() {
                            @Override
                            public void onSetSuccess() {
                                remoteSet = true;
                                flushPendingIce();
                            }
                        }, new SessionDescription(SessionDescription.Type.ANSWER, sdp));
                    }
                    break;
                }
                case "offer": {
                    final String sdp = d.optString("sdp", "");
                    if (!sdp.isEmpty() && pc != null) {
                        pc.setRemoteDescription(new SdpObserverAdapter() {
                            @Override
                            public void onSetSuccess() {
                                createAnswerAndSet(() -> {
                                    if (ws != null && ws.isOpen()) ws.send(mySdpJson("answer"));
                                });
                            }
                        }, new SessionDescription(SessionDescription.Type.OFFER, sdp));
                    }
                    break;
                }
                case "candidate": {
                    JSONObject cand = d.optJSONObject("candidate");
                    if (cand != null) {
                        IceCandidate ic = new IceCandidate(cand.optString("sdpMid"),
                                cand.optInt("sdpMLineIndex", -1), cand.optString("candidate"));
                        if (pc != null && remoteSet) pc.addIceCandidate(ic);
                        else pendingIce.add(ic);
                    }
                    break;
                }
                case "peer-left": {
                    final String pin = d.optString("pin", "");
                    ui.post(() -> removeTile(pin));
                    break;
                }
                case "screen-stop": {
                    final String pin = d.optString("pin", "");
                    ui.post(() -> hideScreenView(pin));
                    break;
                }
                case "error":
                    ui.post(() -> {
                        Toast.makeText(CallActivity.this, "SFU: " + d.optString("error", ""), Toast.LENGTH_SHORT).show();
                        endCall();
                    });
                    break;
            }
        } catch (Exception e) {
            Log.w(TAG, "sfu msg " + e.getMessage());
        }
    }

    private String mySdpJson(String type) {
        try {
            JSONObject o = new JSONObject();
            o.put("type", type);
            o.put("sdp", pc.getLocalDescription().description);
            return o.toString();
        } catch (Exception e) {
            return "";
        }
    }

    // ---------------- 1:1 SSE 信令（由 CallBus 转发） ----------------

    public void onSignaling(String event, JSONObject d) {
        if (ended || !"direct".equals(mode)) return;
        switch (event) {
            case "call-answer": {
                final String sdp = d.optString("sdp", "");
                if (!sdp.isEmpty() && pc != null) {
                    pc.setRemoteDescription(new SdpObserverAdapter() {
                        @Override
                        public void onSetSuccess() {
                            remoteSet = true;
                            flushPendingIce();
                            ui.post(() -> tvStatus.setText("通话中"));
                        }
                    }, new SessionDescription(SessionDescription.Type.ANSWER, sdp));
                }
                break;
            }
            case "call-ice": {
                JSONObject cand = d.optJSONObject("candidate");
                if (cand != null) {
                    IceCandidate ic = new IceCandidate(cand.optString("sdpMid"),
                            cand.optInt("sdpMLineIndex", -1), cand.optString("candidate"));
                    if (pc != null && remoteSet) pc.addIceCandidate(ic);
                    else pendingIce.add(ic);
                }
                break;
            }
            case "call-reject":
                ui.post(() -> {
                    Toast.makeText(this, "对方拒绝了通话", Toast.LENGTH_SHORT).show();
                    endCall();
                });
                break;
            case "call-hangup":
                ui.post(this::endCall);
                break;
        }
    }

    private void flushPendingIce() {
        for (IceCandidate c : pendingIce) {
            try {
                if (pc != null) pc.addIceCandidate(c);
            } catch (Exception e) {
                Log.w(TAG, "flush ice " + e.getMessage());
            }
        }
        pendingIce.clear();
    }

    private void postCallBg(final String type, final String sdp, final String to) {
        MbbmClient.get().runInBg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("type", type);
                b.put("callId", callId);
                b.put("media", media);
                if (sdp != null) b.put("sdp", sdp);
                if (to != null) b.put("to", to.toUpperCase());
                MbbmClient.get().postCall(b);
            } catch (Exception e) {
                Log.w(TAG, "postCall " + type + " " + e.getMessage());
            }
        });
    }

    private void sendIce1to1(IceCandidate c) {
        MbbmClient.get().runInBg(() -> {
            try {
                JSONObject b = new JSONObject();
                b.put("type", "ice");
                b.put("callId", callId);
                b.put("media", media);
                b.put("to", peer.toUpperCase());
                JSONObject cand = new JSONObject();
                cand.put("candidate", c.sdp);
                cand.put("sdpMid", c.sdpMid);
                cand.put("sdpMLineIndex", c.sdpMLineIndex);
                b.put("candidate", cand);
                MbbmClient.get().postCall(b);
            } catch (Exception e) {
                Log.w(TAG, "sendIce " + e.getMessage());
            }
        });
    }

    // ---------------- 控制 ----------------

    private void toggleMute() {
        micOn = !micOn;
        if (localAudio != null) localAudio.setEnabled(micOn);
        btnMute.setText(micOn ? "\uD83C\uDFA4" : "\uD83D\uDE07");
    }

    private void toggleCam() {
        if (!isVideo || localVideo == null) return;
        camOn = !camOn;
        localVideo.setEnabled(camOn);
        btnCam.setText(camOn ? "\uD83D\uDCF7" : "\uD83D\uDEAB");
    }

    // ---------------- 屏幕共享（群通话，协议与 Web 端完全一致） ----------------
    // 上行流 stream id = "screen:<PIN>"，SFU 据此识别；信令走 screen-start / screen-stop。

    private void toggleScreenShare() {
        if (!"group".equals(mode)) {
            Toast.makeText(this, "屏幕共享仅支持群通话", Toast.LENGTH_SHORT).show();
            return;
        }
        if (!sharingScreen) {
            MediaProjectionManager mpm = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
            if (mpm == null) {
                Toast.makeText(this, "设备不支持屏幕共享", Toast.LENGTH_SHORT).show();
                return;
            }
            ScreenShareService.factory = factory;
            ScreenShareService.listener = new ScreenShareService.Listener() {
                @Override
                public void onTrack(VideoTrack t) {
                    ui.post(() -> attachScreenTrack(t));
                }

                @Override
                public void onStopped() {
                    ui.post(() -> stopScreenShare(false));
                }
            };
            startActivityForResult(mpm.createScreenCaptureIntent(), REQ_SCREEN);
        } else {
            stopScreenShare(false);
        }
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_SCREEN) {
            if (res == RESULT_OK && data != null) {
                try {
                    Intent s = new Intent(this, ScreenShareService.class);
                    s.putExtra("mp_data", data);
                    s.putExtra("mp_code", res);
                    startForegroundService(s);
                } catch (Exception e) {
                    Log.w(TAG, "start screen svc " + e.getMessage());
                    Toast.makeText(this, "无法启动屏幕共享", Toast.LENGTH_SHORT).show();
                }
            } else {
                Toast.makeText(this, "已取消屏幕共享", Toast.LENGTH_SHORT).show();
            }
        }
    }

    /** ScreenShareService 采集就绪后回调：把屏幕轨道挂到本地 PC 并触发重协商。 */
    private void attachScreenTrack(VideoTrack t) {
        if (ended || pc == null) {
            // 还没建好连接：丢掉轨道，提示稍后再试
            try {
                if (t != null) t.dispose();
            } catch (Exception ignored) {
            }
            Toast.makeText(this, "请先加入群通话再共享屏幕", Toast.LENGTH_SHORT).show();
            try {
                stopService(new Intent(this, ScreenShareService.class));
            } catch (Exception ignored) {
            }
            return;
        }
        screenTrack = t;
        screenStreamId = "screen:" + myPin;
        screenMs = factory.createLocalMediaStream(screenStreamId);
        screenMs.addTrack(screenTrack);
        List<String> ids = Collections.singletonList(screenStreamId);
        if (screenTrack != null) screenSender = pc.addTrack(screenTrack, ids);
        sharingScreen = true;
        btnScreen.setText("\uD83D\uDEAB");
        if (ws != null && ws.isOpen()) {
            try {
                ws.send("{\"type\":\"screen-start\"}");
            } catch (Exception ignored) {
            }
        }
        createOfferAndSet(() -> {
            if (ws != null && ws.isOpen()) ws.send(mySdpJson("offer"));
        });
    }

    /** 停止屏幕共享。remoteStopped=true 表示对端/系统已停止（无需再发 screen-stop）。 */
    private void stopScreenShare(boolean remoteStopped) {
        if (!sharingScreen && screenTrack == null) return;
        sharingScreen = false;
        if (screenSender != null) {
            try {
                pc.removeTrack(screenSender);
            } catch (Exception ignored) {
            }
            screenSender = null;
        }
        if (!remoteStopped && ws != null && ws.isOpen()) {
            try {
                ws.send("{\"type\":\"screen-stop\"}");
            } catch (Exception ignored) {
            }
        }
        createOfferAndSet(() -> {
            if (ws != null && ws.isOpen()) ws.send(mySdpJson("offer"));
        });
        try {
            stopService(new Intent(this, ScreenShareService.class));
        } catch (Exception ignored) {
        }
        ScreenShareService.listener = null;
        try {
            if (screenTrack != null) screenTrack.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (screenMs != null) screenMs.dispose();
        } catch (Exception ignored) {
        }
        screenTrack = null;
        screenMs = null;
        screenStreamId = null;
        btnScreen.setText("\uD83D\uDDA5\uFE0F");
    }

    private void endCall() {
        if (ended) return;
        ended = true;
        if ("direct".equals(mode)) {
            if ("callee".equals(role) && !answered) postCallBg("reject", null, peer);
            else postCallBg("hangup", null, peer);
        } else if (ws != null && ws.isOpen()) {
            try {
                ws.send("{\"type\":\"leave\"}");
            } catch (Exception ignored) {
            }
        }
        cleanup();
        finish();
    }

    private void cleanup() {
        try {
            if (ws != null) {
                ws.close();
                ws = null;
            }
        } catch (Exception ignored) {
        }
        try {
            if (sharingScreen || screenTrack != null) {
                stopService(new Intent(this, ScreenShareService.class));
            }
        } catch (Exception ignored) {
        }
        ScreenShareService.listener = null;
        try {
            if (screenTrack != null) screenTrack.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (screenMs != null) screenMs.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (screenView != null && isScreenViewInit) screenView.release();
        } catch (Exception ignored) {
        }
        try {
            if (capturer != null) {
                capturer.stopCapture();
                capturer.dispose();
            }
        } catch (Exception ignored) {
        }
        try {
            if (surfaceTextureHelper != null) surfaceTextureHelper.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (localVideo != null) localVideo.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (videoSource != null) videoSource.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (localAudio != null) localAudio.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (audioSource != null) audioSource.dispose();
        } catch (Exception ignored) {
        }
        try {
            if (pc != null) pc.close();
        } catch (Exception ignored) {
        }
        for (Tile t : tiles.values()) {
            try {
                if (t.view != null) t.view.release();
            } catch (Exception ignored) {
            }
        }
        try {
            if (localView != null) localView.release();
        } catch (Exception ignored) {
        }
        try {
            if (remoteView != null) remoteView.release();
        } catch (Exception ignored) {
        }
        try {
            if (eglBase != null) eglBase.release();
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        CallBus.get().unregister(this);
        if (!ended) endCall();
    }

    // ---------------- SDP / Offer 助手 ----------------

    private void createOfferAndSet(final Runnable after) {
        if (pc == null) return;
        pc.createOffer(new SdpObserverAdapter() {
            @Override
            public void onCreateSuccess(SessionDescription sdp) {
                pc.setLocalDescription(new SdpObserverAdapter() {
                    @Override
                    public void onSetSuccess() {
                        if (after != null) after.run();
                    }
                }, sdp);
            }

            @Override
            public void onCreateFailure(String err) {
                Log.w(TAG, "createOffer " + err);
            }
        }, new MediaConstraints());
    }

    private void createAnswerAndSet(final Runnable after) {
        if (pc == null) return;
        pc.createAnswer(new SdpObserverAdapter() {
            @Override
            public void onCreateSuccess(SessionDescription sdp) {
                pc.setLocalDescription(new SdpObserverAdapter() {
                    @Override
                    public void onSetSuccess() {
                        if (after != null) after.run();
                    }
                }, sdp);
            }

            @Override
            public void onCreateFailure(String err) {
                Log.w(TAG, "createAnswer " + err);
            }
        }, new MediaConstraints());
    }

    /** ICE 候选上报：群走 SFU ws，1:1 走 SSE POST。由 pcObserver.onIceCandidate 调用。 */
    private void onLocalIce(IceCandidate c) {
        if (c == null) return;
        if ("group".equals(mode)) {
            if (ws != null && ws.isOpen()) {
                try {
                    JSONObject cand = new JSONObject();
                    cand.put("candidate", c.sdp);
                    cand.put("sdpMid", c.sdpMid);
                    cand.put("sdpMLineIndex", c.sdpMLineIndex);
                    JSONObject o = new JSONObject();
                    o.put("type", "candidate");
                    o.put("candidate", cand);
                    ws.send(o.toString());
                } catch (Exception e) {
                    Log.w(TAG, "ws ice " + e.getMessage());
                }
            }
        } else {
            sendIce1to1(c);
        }
    }

    private static class SdpObserverAdapter implements SdpObserver {
        @Override
        public void onSetSuccess() {
        }

        @Override
        public void onCreateSuccess(SessionDescription sdp) {
        }

        @Override
        public void onCreateFailure(String err) {
        }

        @Override
        public void onSetFailure(String err) {
        }
    }
}
