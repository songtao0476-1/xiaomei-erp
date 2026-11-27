package com.mbbm.im.activity;

import com.mbbm.im.util.ThemeColors;

import android.Manifest;
import android.content.ClipboardManager;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.media.MediaRecorder;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.Looper;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.GridView;
import android.widget.ImageButton;
import android.widget.ImageView;
import android.widget.ArrayAdapter;
import android.widget.ListView;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.PopupMenu;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AlertDialog;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.recyclerview.widget.GridLayoutManager;
import androidx.recyclerview.widget.LinearLayoutManager;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.adapter.MessageAdapter;
import com.mbbm.im.model.Conversation;
import com.mbbm.im.model.Message;
import com.mbbm.im.model.User;
import com.mbbm.im.repository.ChatRepository;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.util.AvatarHelper;
import com.mbbm.im.util.Pref;
import com.mbbm.im.util.UxLogic;
import com.mbbm.im.security.ScreenshotDetector;
import com.mbbm.im.view.WatermarkView;
import com.mbbm.im.util.VoicePlayer;
import com.mbbm.im.ime.XiaomeiImeEngine;
import com.mbbm.im.ime.XiaomeiImeBar;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

public class ChatActivity extends AppCompatActivity implements ChatRepository.ChatListener,
        MessageAdapter.OnMessageAction, MessageAdapter.OnQuoteClick, MessageAdapter.OnReactionToggle,
        MessageAdapter.OnCopy {
    private String key, title;
    private boolean isGroup;
    private String jumpToId;   // v1.15.0：全局搜索跳转定位的目标消息 id
    private RecyclerView rv;
    private MessageAdapter adapter;
    private ChatRepository repo;
    private EditText etInput;
    private ImageButton btnSend;
    private long burnTtl = 0; // 阅后即焚时长（毫秒），0=关闭
    private TextView tvSub;
    private TextView tvName;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private Runnable typingReset;
    private static final int REQ_PICK = 1001;
    private WatermarkView watermark;
    private ScreenshotDetector shotDetector;
    private boolean restoringDraft = false;

    // 表情面板
    private RecyclerView rvEmoji;
    private boolean emojiOpen = false;
    private static final String[] EMOJIS = {
            "😀", "😁", "😂", "🤣", "😊", "😍", "😘", "😎",
            "🤔", "😅", "😭", "😡", "👍", "👎", "👌", "🙏",
            "💪", "🎉", "❤️", "🔥", "✨", "⭐", "🌹", "☕",
            "🍻", "📱", "💡", "✅", "❌", "⚠️", "💯", "🚀",
            "😴", "🤝", "😇", "🥳", "😢", "😜", "🤩", "😏",
            "💔", "🌟", "🍀", "👏", "💤", "🙈", "😉", "😋"
    };
    private static final String[] REACTIONS = {"👍", "❤️", "😂", "🎉", "🙏", "🔥", "😍", "👏", "💯", "😢"};

    // 搜索
    private LinearLayout searchBar;
    private EditText etSearch;
    private TextView tvSearchCount;
    private volatile int searchVersion;   // v1.38.0 全量本地搜索的竞态防护：仅采纳最后一次输入的结果
    private boolean searching = false;

    // 引用回复
    private LinearLayout quoteBar;
    private TextView tvQuoteBarSender;
    private TextView tvQuoteBarText;
    private Message pendingReply;

    // 群@提及（待发送的被@ PIN 列表）
    private java.util.ArrayList<String> pendingAt = new java.util.ArrayList<>();
    private String baseHint = "发消息…";

    // 语音录制
    private android.widget.TextView btnVoiceInline;
    private boolean voiceMode = false; // true=显示按住说话占位按钮，false=显示文字输入框
    private MediaRecorder recorder;
    private File voiceFile;
    private long voiceStartTs;
    private boolean voiceCancel;
    // 录音浮层（微信式可视化面板）
    private View voiceOverlay;          // 半透明遮罩+居中卡片容器
    private TextView tvVoiceSec;        // 已录秒数
    private TextView tvVoiceStatus;     // 「松开发送 · 上滑取消」/「松开取消」
    private final android.os.Handler voiceTicker = new android.os.Handler(Looper.getMainLooper());
    private Runnable voiceTick;

    // 新消息悬浮按钮
    private TextView newMsgPill;
    private int newCount = 0;

    // 多选操作栏
    private LinearLayout inputBar;
    private LinearLayout selectionBar;
    private TextView tvSelCount;

    // 小莓输入法增强层（对接小莓大脑 /api/ime）
    private XiaomeiImeEngine xiaomeiIme;
    private XiaomeiImeBar xiaomeiImeBar;
    private final android.os.Handler imeHandler = new android.os.Handler(Looper.getMainLooper());
    private Runnable imeDebounce;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_chat);
        repo = ChatRepository.get(this);
        key = getIntent().getStringExtra("key");
        title = getIntent().getStringExtra("title");
        isGroup = getIntent().getBooleanExtra("isGroup", false);
        jumpToId = getIntent().getStringExtra("jumpToId");

        tvName = findViewById(R.id.tv_name);
        tvSub = findViewById(R.id.tv_sub);
        ImageView avatar = findViewById(R.id.img_avatar);
        tvName.setText(title);
        tvSub.setText(isGroup ? "群聊" : "单聊");
        avatar.setImageDrawable(AvatarHelper.avatar(this, title, isGroup ? "#E53935" : key.substring(2)));

        ImageButton back = findViewById(R.id.btn_back);
        back.setOnClickListener(v -> {
            repo.closeChat();
            finish();
        });

        rv = findViewById(R.id.rv_messages);
        rv.setLayoutManager(new LinearLayoutManager(this));
        // 聊天背景（设置页可切换：0 纯黑 / 1 霓虹渐变 / 2 深空蓝）
        String bg = Pref.get(this, Pref.K_CHAT_BG, "0");
        if ("1".equals(bg)) rv.setBackgroundResource(R.drawable.bg_chat_neon);
        else if ("2".equals(bg)) rv.setBackgroundResource(R.drawable.bg_chat_space);
        else rv.setBackgroundColor(0xFF0A0B0E);
        adapter = new MessageAdapter();
        // v1.46.0：发送失败气泡点击重发（复用原 clientId，服务端幂等去重）
        adapter.setRetryListener(this::retrySend);
        adapter.setActionListener(this);
        adapter.setImageClickListener(this::openViewer);
        // v1.41.0：E2EE 多图批量查看（逐张按消息 id 解密，左右翻页）
        adapter.setImageBrowseListener(this::openViewerEx);
        adapter.setFileOpenListener(this::openFile);
        // v1.39.0：E2EE 文件字节来源——Repository 下载密文→会话密钥解密，零明文落盘
        adapter.setFileBytesResolver(repo::openFileBytes);
        adapter.setQuoteListener(this);
        adapter.setReactionListener(this);
        adapter.setCopyListener(this);
        adapter.setSelectionListener(count -> tvSelCount.setText("已选 " + count));
        rv.setAdapter(adapter);
        VoicePlayer.setListener((id, fraction, playing) -> runOnUiThread(() -> adapter.updateVoiceProgress(id, fraction, playing)));

        etInput = findViewById(R.id.et_input);
        baseHint = etInput.getHint() != null ? etInput.getHint().toString() : "发消息…";
        updateAtHint();

        // ===== 小莓输入法增强层（2026-08-24） =====
        // engine/候选条先建好，视图插入推迟到 inputBar 赋值后（见下方 inputBar 初始化块）。
        xiaomeiIme = new XiaomeiImeEngine(this);
        String myPin = Pref.get(this, Pref.K_PIN, "");
        xiaomeiIme.setPin(myPin);
        xiaomeiImeBar = new XiaomeiImeBar(this);
        xiaomeiImeBar.setOnCandPick((word, source) -> {
            replaceLastPinyin(word);
            xiaomeiIme.learn(word, lastPinyinOf(etInput.getText().toString()));
            xiaomeiImeBar.hide();
        });

        btnSend = findViewById(R.id.btn_send);
        btnSend.setOnClickListener(v -> doSend());
        applySendEnabled(etInput.getText()); // v1.48.0：空/纯空格草稿进入时也保持禁用态

        // 语音内联占位按钮（隐藏在 EditText 之下，voiceMode 开启时显示）
        btnVoiceInline = findViewById(R.id.btn_voice_inline);
        btnVoiceInline.setOnTouchListener(this::onVoiceTouch);
        applyVoiceMode();

        // v1.48.0：第三方/外文输入法可能把多行框的发送键上报为 DONE 或 IME_NULL+ENTER，
        // 统一走纯逻辑策略 InputPolicy（此前该类是死代码，导致这些输入法按发送键无效）。
        // 刻意传 0 作 keyCode：多行输入时硬回车仍换行，不误触发发送。
        etInput.setOnEditorActionListener((tv, actionId, ev) -> {
            if (com.mbbm.im.core.InputPolicy.isSendAction(actionId, 0)) {
                doSend();
                return true;
            }
            return false;
        });
        etInput.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {
            }

            public void onTextChanged(CharSequence s, int a, int b, int c) {
                if (!restoringDraft) repo.notifyTyping(key, true);
            }

            public void afterTextChanged(android.text.Editable s) {
                // v1.48.0：空文本/纯空格时禁用发送键，避免点了毫无反馈
                applySendEnabled(s);
                // 小莓输入法：输入变化 debounce 后查小莓大脑候选
                scheduleXiaomeiIme();
            }
        });
        ImageButton imgBtn = findViewById(R.id.btn_image);
        imgBtn.setOnClickListener(v -> showPlusDrawer());

        // 表情面板
        rvEmoji = findViewById(R.id.rv_emoji);
        rvEmoji.setLayoutManager(new GridLayoutManager(this, 8));
        rvEmoji.setAdapter(new EmojiAdapter());

        // 搜索
        searchBar = findViewById(R.id.search_bar);
        etSearch = findViewById(R.id.et_search);
        tvSearchCount = findViewById(R.id.tv_search_count);
        findViewById(R.id.btn_search).setOnClickListener(v -> toggleSearch());
        findViewById(R.id.btn_search_close).setOnClickListener(v -> closeSearch());
        findViewById(R.id.btn_more).setOnClickListener(v -> showMoreMenu(v));
        findViewById(R.id.btn_call_audio).setOnClickListener(v -> startCall("audio"));
        findViewById(R.id.btn_call_video).setOnClickListener(v -> startCall("video"));
        etSearch.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence s, int a, int b, int c) {
            }

            public void onTextChanged(CharSequence s, int a, int b, int c) {
                adapter.filter(s.toString());
                final String q = s == null ? "" : s.toString().trim();
                if (q.isEmpty()) {
                    tvSearchCount.setText(R.string.search_hint_empty);
                    return;
                }
                // 即时展示已加载列表内的匹配数
                final int loaded = adapter.matchCount();
                tvSearchCount.setText(getString(R.string.search_loaded_count, loaded));
                // v1.38.0 全量本地检索：覆盖未加载进列表的早前历史（含 E2EE 本地明文缓存），计数合并
                final int v = ++searchVersion;
                repo.client().runInBg(() -> {
                    final int total = repo.store().searchLocal(key, q, 200).size();
                    repo.client().runOnUi(() -> {
                        if (v == searchVersion) tvSearchCount.setText(getString(R.string.search_total_count, loaded, total));
                    });
                });
            }

            public void afterTextChanged(android.text.Editable s) {
            }
        });

        // 引用回复条
        quoteBar = findViewById(R.id.quote_bar);
        tvQuoteBarSender = findViewById(R.id.tv_quote_bar_sender);
        tvQuoteBarText = findViewById(R.id.tv_quote_bar_text);
        findViewById(R.id.btn_quote_close).setOnClickListener(v -> clearReply());

        // 新消息悬浮按钮
        newMsgPill = findViewById(R.id.new_msg_pill);
        newMsgPill.setOnClickListener(v -> {
            scrollBottom();
            newCount = 0;
            hidePill();
        });

        // 多选操作栏
        inputBar = findViewById(R.id.input_bar);
        // 把小莓输入法候选条插入输入框上方
        if (inputBar != null && xiaomeiImeBar != null) {
            int idx = inputBar.indexOfChild(etInput);
            inputBar.addView(xiaomeiImeBar, idx < 0 ? 0 : idx);
        }
        selectionBar = findViewById(R.id.selection_bar);
        tvSelCount = findViewById(R.id.tv_sel_count);
        findViewById(R.id.btn_sel_forward).setOnClickListener(v -> batchForward());
        findViewById(R.id.btn_sel_copy).setOnClickListener(v -> batchCopy());
        findViewById(R.id.btn_sel_delete).setOnClickListener(v -> batchDelete());
        findViewById(R.id.btn_sel_cancel).setOnClickListener(v -> exitSelectMode());
        rv.addOnScrollListener(new RecyclerView.OnScrollListener() {
            @Override
            public void onScrolled(RecyclerView r, int dx, int dy) {
                if (isAtBottom()) {
                    newCount = 0;
                    hidePill();
                }
            }
        });

        String draft = repo.getDraft(key);
        if (draft != null && !draft.isEmpty()) {
            restoringDraft = true;
            etInput.setText(draft);
            etInput.setSelection(draft.length());
            restoringDraft = false;
        }

        repo.openConversation(key, this, new com.mbbm.im.api.MbbmClient.Callback<List<Message>>() {
            @Override
            public void onResult(List<Message> list) {
                adapter.setData(list, repo.firstUnreadIdAtOpen);
                if (repo.isConvEncrypted(key)) tvName.setText(title + " 🔒");
                int up = adapter.getUnreadDividerPos();
                if (up >= 0) rv.scrollToPosition(up);
                else scrollBottom();
                updatePeerStatus();
                if (jumpToId != null && !jumpToId.isEmpty()) jumpToMessage(jumpToId);
            }

            @Override
            public void onError(Exception e) {
                Toast.makeText(ChatActivity.this, "加载失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
            }
        });

        setupSecurityLayer();
    }

    // ---------------- 小莓输入法增强层辅助 ----------------

    /** 输入变化后 debounce 查询小莓大脑候选 */
    private void scheduleXiaomeiIme() {
        if (xiaomeiIme == null || xiaomeiImeBar == null) return;
        if (imeDebounce != null) imeHandler.removeCallbacks(imeDebounce);
        imeDebounce = () -> {
            String text = etInput.getText().toString();
            String py = lastPinyinOf(text);
            if (py.isEmpty()) { xiaomeiImeBar.hide(); return; }
            String ctx = text.length() > py.length() ? text.substring(0, text.length() - py.length()) : "";
            xiaomeiIme.query(py, ctx, cands -> xiaomeiImeBar.showCands(cands));
        };
        imeHandler.postDelayed(imeDebounce, 260);
    }

    /** 取文本末尾的连续拼音段（a-z） */
    private static String lastPinyinOf(String text) {
        if (text == null) return "";
        int i = text.length();
        while (i > 0 && text.charAt(i - 1) >= 'a' && text.charAt(i - 1) <= 'z') i--;
        return text.substring(i);
    }

    /** 把末尾拼音段替换为选中的候选词 */
    private void replaceLastPinyin(String word) {
        String text = etInput.getText().toString();
        int cut = text.length() - lastPinyinOf(text).length();
        String newText = text.substring(0, cut) + word;
        etInput.setText(newText);
        etInput.setSelection(newText.length());
    }

    // ---------------- \u9632\u6cc4\u9732\uff1aPIN \u6c34\u5370 + \u622a\u5c4f\u7559\u75d5 ----------------

    /** \u88c5\u8f7d PIN \u6c34\u5370\u5c42\u5e76\u542f\u52a8\u622a\u5c4f\u68c0\u6d4b\u3002 */
    private void setupSecurityLayer() {
        try {
            String mePin = Pref.get(this, Pref.K_PIN, "");
            String stamp = new java.text.SimpleDateFormat("yyyy-MM-dd").format(new java.util.Date());
            watermark = new WatermarkView(this);
            watermark.setWatermark((mePin.isEmpty() ? "MBBM" : mePin) + "  \u00b7  " + stamp);
            ViewGroup content = (ViewGroup) findViewById(android.R.id.content);
            ViewGroup page = (ViewGroup) content.getChildAt(0);
            page.addView(watermark, new FrameLayout.LayoutParams(
                    FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        } catch (Throwable ignored) {
        }

        shotDetector = new ScreenshotDetector(this, this::onScreenshotDetected);
        shotDetector.start();
    }

    /** \u672c\u673a\u622a\u5c4f\u88ab\u68c0\u6d4b\u5230\uff1a\u8f7b\u9707 + \u8b66\u793a + \u901a\u77e5\u5bf9\u65b9\u3002 */
    private void onScreenshotDetected() {
        vibrate(new long[]{0, 60, 90, 60});
        Toast.makeText(this,
                "\u5df2\u68c0\u6d4b\u5230\u622a\u5c4f\uff1a\u5bf9\u65b9\u5c06\u6536\u5230\u9707\u52a8\u63d0\u9192\uff0c\u622a\u56fe\u542b\u4f60\u7684 PIN \u6c34\u5370",
                Toast.LENGTH_LONG).show();
        if (repo != null) repo.notifyScreenshot(key, isGroup);
    }

    /** \u6536\u5230\u5bf9\u65b9\u622a\u5c4f\u544a\u8b66\uff1a\u5f3a\u9707\u52a8 + \u9192\u76ee\u63d0\u793a\u3002 */
    @Override
    public void onScreenshotAlert(String from, boolean fromGroup) {
        String mePin = Pref.get(this, Pref.K_PIN, "");
        if (from != null && !from.isEmpty() && from.equalsIgnoreCase(mePin)) return; // \u81ea\u5df1\u7684\u622a\u5c4f\u4e0d\u91cd\u590d\u63d0\u9192
        vibrate(new long[]{0, 240, 120, 240, 120, 360});
        if (isFinishing() || isDestroyed()) return;
        String who = (from == null || from.isEmpty()) ? "\u5bf9\u65b9" : from;
        new AlertDialog.Builder(this)
                .setTitle("\u622a\u5c4f\u63d0\u9192")
                .setMessage(who + " \u521a\u521a\u622a\u5c4f\u4e86\u672c\u6b21\u4f1a\u8bdd\u3002\n\n\u5bf9\u65b9\u622a\u56fe\u4e2d\u5305\u542b\u5176 PIN \u6c34\u5370\uff0c\u5185\u5bb9\u5916\u6cc4\u53ef\u6eaf\u6e90\u3002")
                .setPositiveButton("\u77e5\u9053\u4e86", null)
                .show();
    }

    private void vibrate(long[] pattern) {
        try {
            Vibrator v = (Vibrator) getSystemService(VIBRATOR_SERVICE);
            if (v == null || !v.hasVibrator()) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                v.vibrate(VibrationEffect.createWaveform(pattern, -1));
            } else {
                v.vibrate(pattern, -1);
            }
        } catch (Throwable ignored) {
        }
    }

    @Override
    protected void onDestroy() {
        // v1.46.0：仅返回键 closeChat 会让系统返回键路径的发送回调投进新会话；
        // 统一在销毁时解绑，避免 Activity 泄漏与跨会话气泡串号。
        if (repo != null) repo.closeChat();
        hideVoiceOverlay();
        if (shotDetector != null) {
            shotDetector.stop();
            shotDetector = null;
        }
        super.onDestroy();
    }

    // ---------------- 引用回复 ----------------

    private void setReply(Message m) {
        pendingReply = m;
        quoteBar.setVisibility(View.VISIBLE);
        tvQuoteBarSender.setText(m.mine ? "我" : (m.from != null ? m.from : "对方"));
        String t = m.text;
        if ("file".equals(m.kind)) t = "[图片]".equals(t) || t == null ? "[文件]" : "[文件] " + (m.fileName != null ? m.fileName : "");
        if ("voice".equals(m.kind)) t = "[语音]";
        if (t == null || t.isEmpty()) t = "[消息]";
        tvQuoteBarText.setText(t);
        etInput.requestFocus();
    }

    private void clearReply() {
        pendingReply = null;
        quoteBar.setVisibility(View.GONE);
    }

    /** v1.48.0：输入为空/纯空格时禁用发送键并降低透明度，给出可感知的「不可发送」反馈。
     *  doSend() 内的 trim() 判空保留作第二道防线。 */
    private void applySendEnabled(CharSequence s) {
        boolean enabled = com.mbbm.im.core.InputUiLogic.canSend(s);
        btnSend.setEnabled(enabled);
        btnSend.setAlpha(enabled ? 1f : 0.45f);
    }

    // ---------------- 发送 ----------------

    private void doSend() {
        if (searching) closeSearch();
        String text = etInput.getText().toString().trim();
        if (text.isEmpty()) return;
        etInput.setText("");
        repo.setBurnTtl(burnTtl);
        repo.notifyTyping(key, false);
        final String rid = pendingReply != null ? pendingReply.id : null;
        final String rsen = pendingReply != null ? (pendingReply.mine ? "我" : (pendingReply.from != null ? pendingReply.from : "对方")) : null;
        final String rtxt = pendingReply != null ? (pendingReply.text != null ? pendingReply.text : "") : null;
        clearReply();
        final java.util.List<String> atList =
                (isGroup && pendingAt != null && !pendingAt.isEmpty()) ? new java.util.ArrayList<>(pendingAt) : null;
        pendingAt.clear();
        updateAtHint();
        repo.send(key, text, rid, rsen, rtxt, atList, new com.mbbm.im.api.MbbmClient.Callback<Message>() {
            @Override
            public void onResult(Message m) {
                scrollBottom();
                repo.clearDraft(key);
            }

            @Override
            public void onError(Exception e) {
                Toast.makeText(ChatActivity.this, "发送失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
            }
        });
    }

    // ---------------- 定时发送（原生能力，微信无；选未来时间后由后端 Cron 投递） ----------------

    /** 先选日期、再选时间，组合成未来时间戳后调后端 /api/schedule；单聊与群聊均支持。 */
    private void doScheduleSend() {
        if (searching) closeSearch();
        final String text = etInput.getText().toString().trim();
        if (text.isEmpty()) {
            Toast.makeText(this, "请先输入要定时发送的内容", Toast.LENGTH_SHORT).show();
            return;
        }
        final java.util.Calendar cal = java.util.Calendar.getInstance();
        android.app.DatePickerDialog dp = new android.app.DatePickerDialog(this,
                (v, y, m, d) -> {
                    cal.set(y, m, d);
                    android.app.TimePickerDialog tp = new android.app.TimePickerDialog(this,
                            (v2, hh, mm) -> {
                                cal.set(java.util.Calendar.HOUR_OF_DAY, hh);
                                cal.set(java.util.Calendar.MINUTE, mm);
                                cal.set(java.util.Calendar.SECOND, 0);
                                cal.set(java.util.Calendar.MILLISECOND, 0);
                                long sendAt = cal.getTimeInMillis();
                                if (sendAt <= System.currentTimeMillis()) {
                                    Toast.makeText(ChatActivity.this, "请选择未来的时间", Toast.LENGTH_SHORT).show();
                                    return;
                                }
                                scheduleSendInternal(text, sendAt);
                            },
                            cal.get(java.util.Calendar.HOUR_OF_DAY),
                            cal.get(java.util.Calendar.MINUTE), true);
                    tp.show();
                },
                cal.get(java.util.Calendar.YEAR),
                cal.get(java.util.Calendar.MONTH),
                cal.get(java.util.Calendar.DAY_OF_MONTH));
        dp.show();
    }

    private void scheduleSendInternal(final String text, final long sendAt) {
        final String tk = com.mbbm.im.api.MbbmClient.get().getToken();
        if (tk == null || tk.isEmpty()) {
            Toast.makeText(this, "未登录，无法定时发送", Toast.LENGTH_SHORT).show();
            return;
        }
        // 在 UI 线程捕获会话上下文，避免后台执行期间切会话导致排期投进别的会话。
        final String chatKey = key;
        final boolean group = isGroup;
        final String peer = (chatKey != null && chatKey.length() > 2) ? chatKey.substring(2) : "";
        new Thread(() -> {
            try {
                // v1.47.0：E2EE 会话先密封再排期；加密失败直接抛出，绝不落明文到 D1。
                final com.mbbm.im.util.ScheduleE2EELogic.Sealed sealed = repo.sealForSchedule(chatKey, text);
                final long burnMs = repo.consumeBurnTtl();
                org.json.JSONObject r = com.mbbm.im.net.ApiClient.scheduleSend(
                        tk, peer, sealed.text, sendAt, group ? peer : "", group,
                        sealed.enc, com.mbbm.im.util.SendReliabilityLogic.toServerBurnSeconds(burnMs));
                if (r != null && r.has("id")) {
                    runOnUiThread(() -> {
                        etInput.setText("");
                        java.text.SimpleDateFormat sdf = new java.text.SimpleDateFormat("M月d日 HH:mm", java.util.Locale.CHINA);
                        String label = sealed.enc ? "🔒 已加密定时发送：" : "已设定定时发送：";
                        Toast.makeText(ChatActivity.this, label + sdf.format(new java.util.Date(sendAt)), Toast.LENGTH_LONG).show();
                    });
                } else {
                    final String err = (r == null) ? "空响应" : r.optString("error", "未知错误");
                    runOnUiThread(() -> Toast.makeText(ChatActivity.this, "定时失败：" + err, Toast.LENGTH_SHORT).show());
                }
            } catch (Exception e) {
                String msg = e.getMessage();
                final String err = (msg == null || msg.isEmpty()) ? "未知错误" : msg;
                runOnUiThread(() -> Toast.makeText(ChatActivity.this, "定时失败：" + err, Toast.LENGTH_LONG).show());
            }
        }).start();
    }

    /** 根据待发送 @列表 更新输入框提示（“已@ N 人”）。 */
    private void updateAtHint() {
        if (etInput == null) return;
        if (isGroup && pendingAt != null && !pendingAt.isEmpty()) {
            etInput.setHint("已@ " + pendingAt.size() + " 人");
        } else {
            etInput.setHint(baseHint);
        }
    }

    /** 发起通话（1:1 或群）。direct 模式走 SSE 信令；group 模式连 SFU 中转（不限人数）。 */
    private void startCall(String media) {
        if (com.mbbm.im.call.CallBus.get().isActive()) {
            Toast.makeText(this, "通话进行中", Toast.LENGTH_SHORT).show();
            return;
        }
        String peer = (key != null && key.length() > 2) ? key.substring(2) : "";
        if (peer.isEmpty()) {
            Toast.makeText(this, "无效会话", Toast.LENGTH_SHORT).show();
            return;
        }
        Intent it = new Intent(this, com.mbbm.im.call.CallActivity.class);
        it.putExtra("mode", isGroup ? "group" : "direct");
        it.putExtra("peer", peer);
        it.putExtra("media", media);
        it.putExtra("role", "caller");
        startActivity(it);
    }

    private void toggleEmoji() {
        emojiOpen = !emojiOpen;
        rvEmoji.setVisibility(emojiOpen ? View.VISIBLE : View.GONE);
        if (emojiOpen) {
            if (searching) closeSearch();
            hideKeyboard();
        }
    }

    private void toggleSearch() {
        searching = !searching;
        if (searching) {
            searchBar.setVisibility(View.VISIBLE);
            if (emojiOpen) {
                emojiOpen = false;
                rvEmoji.setVisibility(View.GONE);
            }
            etSearch.setText("");
            etSearch.requestFocus();
            showKeyboard(etSearch);
        } else {
            closeSearch();
        }
    }

    private void closeSearch() {
        searching = false;
        searchBar.setVisibility(View.GONE);
        adapter.clearFilter();
        tvSearchCount.setText("");
        hideKeyboard();
    }

    private void hideKeyboard() {
        InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null) imm.hideSoftInputFromWindow(etInput.getWindowToken(), 0);
    }

    private void showKeyboard(View v) {
        InputMethodManager imm = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
        if (imm != null) imm.showSoftInput(v, InputMethodManager.SHOW_IMPLICIT);
    }

    private class EmojiAdapter extends RecyclerView.Adapter<EmojiAdapter.EVH> {
        @Override
        public EVH onCreateViewHolder(ViewGroup p, int vt) {
            TextView tv = new TextView(ChatActivity.this);
            tv.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            tv.setGravity(Gravity.CENTER);
            tv.setTextSize(24);
            tv.setPadding(6, 12, 6, 12);
            return new EVH(tv);
        }

        @Override
        public void onBindViewHolder(EVH h, int i) {
            final String e = EMOJIS[i];
            h.tv.setText(e);
            h.tv.setOnClickListener(v -> insertEmoji(e));
        }

        @Override
        public int getItemCount() {
            return EMOJIS.length;
        }

        class EVH extends RecyclerView.ViewHolder {
            TextView tv;

            EVH(TextView v) {
                super(v);
                tv = v;
            }
        }
    }

    private void insertEmoji(String e) {
        int start = etInput.getSelectionStart();
        int end = etInput.getSelectionEnd();
        etInput.getText().replace(Math.min(start, end), Math.max(start, end), e);
        int pos = Math.min(start, end) + e.length();
        etInput.setSelection(pos);
        etInput.requestFocus();
    }

    private void showPlusDrawer() {
        // 抽屉打开时收起键盘，避免挤压
        View et = etInput;
        if (et != null) {
            android.view.inputmethod.InputMethodManager imm =
                (android.view.inputmethod.InputMethodManager) getSystemService(android.content.Context.INPUT_METHOD_SERVICE);
            if (imm != null) imm.hideSoftInputFromWindow(et.getWindowToken(), 0);
        }
        android.view.View view = getLayoutInflater().inflate(R.layout.layout_drawer_chat_plus, null);
        final com.google.android.material.bottomsheet.BottomSheetDialog dialog =
            new com.google.android.material.bottomsheet.BottomSheetDialog(this);
        dialog.setContentView(view);

        // 同步阅后即焚状态角标
        android.widget.TextView burnState = view.findViewById(R.id.ds_burn_state);
        android.widget.TextView burnLabel = view.findViewById(R.id.ds_burn_label);
        if (burnTtl > 0) {
            burnState.setText(formatBurnShort(burnTtl));
            burnLabel.setTextColor(ThemeColors.danger(this));
        } else {
            burnState.setText("");
            burnLabel.setTextColor(ThemeColors.text(this));
        }

        view.findViewById(R.id.ds_voice).setOnClickListener(v -> {
            dialog.dismiss();
            toggleVoiceMode();
        });
        view.findViewById(R.id.ds_emoji).setOnClickListener(v -> {
            dialog.dismiss();
            // 进入表情面板前先退出语音模式，避免 EditText 隐藏
            if (voiceMode) toggleVoiceMode();
            toggleEmoji();
        });
        view.findViewById(R.id.ds_burn).setOnClickListener(v -> {
            dialog.dismiss();
            showBurnDialog();
        });
        view.findViewById(R.id.ds_image).setOnClickListener(v -> {
            dialog.dismiss();
            pickImage();
        });
        view.findViewById(R.id.ds_phrase).setOnClickListener(v -> {
            dialog.dismiss();
            showQuickPhrases();
        });
        view.findViewById(R.id.ds_ai).setOnClickListener(v -> {
            dialog.dismiss();
            showAiSheet();
        });
        view.findViewById(R.id.ds_schedule).setOnClickListener(v -> {
            dialog.dismiss();
            doScheduleSend();
        });
        view.findViewById(R.id.ds_outbox).setOnClickListener(v -> {
            dialog.dismiss();
            startActivity(new Intent(ChatActivity.this, ScheduledActivity.class));
        });

        dialog.show();
    }

    /** 切换文字 / 语音 输入模式（语音模式时输入框隐藏，按住说话按钮显示） */
    private void toggleVoiceMode() {
        voiceMode = !voiceMode;
        applyVoiceMode();
        Toast.makeText(this, voiceMode ? "按住 说话 · 上滑取消" : "已切换回键盘", Toast.LENGTH_SHORT).show();
    }

    private void applyVoiceMode() {
        if (etInput == null || btnVoiceInline == null) return;
        if (voiceMode) {
            etInput.setVisibility(View.GONE);
            btnVoiceInline.setVisibility(View.VISIBLE);
        } else {
            etInput.setVisibility(View.VISIBLE);
            btnVoiceInline.setVisibility(View.GONE);
        }
    }

    private String formatBurnShort(long ttl) {
        if (ttl <= 0) return "";
        if (ttl < 60000) return (ttl / 1000) + "s";
        if (ttl < 3600000) return (ttl / 60000) + "m";
        return (ttl / 3600000) + "h";
    }

    private void showBurnDialog() {
        final String[] items = {"关闭", "10 秒后焚", "1 分钟后焚", "5 分钟后焚", "1 小时后焚"};
        final long[] vals = {0, 10000, 60000, 300000, 3600000};
        int cur = 0;
        for (int i = 0; i < vals.length; i++) if (vals[i] == burnTtl) cur = i;
        new androidx.appcompat.app.AlertDialog.Builder(this)
            .setTitle("阅后即可焚")
            .setSingleChoiceItems(items, cur, (d, which) -> {
                burnTtl = vals[which];
                d.dismiss();
                Toast.makeText(this,
                        burnTtl > 0 ? "已开启阅后即焚" : "已关闭阅后即焚",
                        Toast.LENGTH_SHORT).show();
            }).show();
    }

    private void showMoreMenu(View anchor) {
        PopupMenu pm = new PopupMenu(this, anchor);
        pm.getMenu().add(0, 1, 0, "\u5b89\u5168\u8bf4\u660e");
        pm.getMenu().add(0, 11, 0, "\u5168\u5c40\u641c\u7d22");
        if (isGroup) {
            pm.getMenu().add(0, 10, 0, "\u7fa4@\u63d0\u53ca");
            pm.getMenu().add(0, 9, 0, "\u7fa4\u6210\u5458\u7ba1\u7406");
            pm.getMenu().add(0, 12, 0, "\u7fa4\u91cd\u547d\u540d");
            pm.getMenu().add(0, 13, 0, "\u9000\u51fa\u7fa4\u804a");
        }
        pm.setOnMenuItemClickListener(item -> {
            if (item.getItemId() == 1) showSecurityInfo();
            else if (item.getItemId() == 11) startActivity(new Intent(ChatActivity.this, SearchActivity.class));
            else if (item.getItemId() == 10) showAtPicker();
            else if (item.getItemId() == 9) showGroupMembers();
            else if (item.getItemId() == 12) showRenameDialog();
            else if (item.getItemId() == 13) confirmLeaveGroup();
            return true;
        });
        pm.show();
    }

    /** 群@提及：多选被@成员（PIN），发送时一并上报后端 atList，免打扰下仍强提醒对方。 */
    private void showAtPicker() {
        final String gid = isGroup ? key.substring(2) : "";
        repo.client().runInBg(() -> {
            try {
                MbbmClient.GroupInfo g = null;
                for (MbbmClient.GroupInfo x : repo.client().getGroups()) {
                    if (gid.equalsIgnoreCase(x.id)) { g = x; break; }
                }
                if (g == null) return;
                final java.util.ArrayList<String> members = new java.util.ArrayList<>(g.members);
                final boolean[] checked = new boolean[members.size()];
                for (int i = 0; i < members.size(); i++) checked[i] = pendingAt.contains(members.get(i).toUpperCase());
                repo.client().runOnUi(() -> {
                    new AlertDialog.Builder(ChatActivity.this)
                            .setTitle("\u7fa4@\u63d0\u53ca\uff08\u9009\u62e9\u88ab@\u6210\u5458\uff09")
                            .setMultiChoiceItems(members.toArray(new String[0]), checked,
                                    (d, which, isChk) -> checked[which] = isChk)
                            .setPositiveButton("\u786e\u5b9a", (d, w) -> {
                                pendingAt.clear();
                                for (int i = 0; i < members.size(); i++) if (checked[i]) pendingAt.add(members.get(i).toUpperCase());
                                updateAtHint();
                                Toast.makeText(ChatActivity.this,
                                        pendingAt.isEmpty() ? "\u5df2\u6e05\u9664@" : ("\u5df2@ " + pendingAt.size() + " \u4eba"),
                                        Toast.LENGTH_SHORT).show();
                            })
                            .setNegativeButton("\u53d6\u6d88", null)
                            .show();
                });
            } catch (Exception e) {
                repo.client().runOnUi(() -> Toast.makeText(ChatActivity.this, "加载失败：" + e.getMessage(), Toast.LENGTH_SHORT).show());
            }
        });
    }

    /** \u4f1a\u8bdd\u5b89\u5168\u8bf4\u660e\uff1a\u7981\u6b62\u5bfc\u51fa + \u622a\u5c4f\u6c34\u5370 + \u622a\u5c4f\u7559\u75d5\u3002 */
    private void showSecurityInfo() {
        String mePin = Pref.get(this, Pref.K_PIN, "");
        new AlertDialog.Builder(this)
                .setTitle("\u4f1a\u8bdd\u5b89\u5168")
                .setMessage("\u3010\u7981\u6b62\u5bfc\u51fa\u3011\u672c\u4f1a\u8bdd\u4e0d\u63d0\u4f9b\u4efb\u4f55\u804a\u5929\u8bb0\u5f55\u5bfc\u51fa\u529f\u80fd\uff0c\u6d88\u606f\u4ec5\u5b58\u4e8e\u672c\u673a\u7f13\u5b58\u3002\n\n"
                        + "\u3010\u622a\u5c4f\u6c34\u5370\u3011\u5c4f\u5e55\u5df2\u53e0\u52a0\u4f60\u7684 PIN\uff08" + mePin + "\uff09\u4e0e\u65f6\u95f4\u6c34\u5370\uff0c\u4efb\u4f55\u622a\u5c4f\u5747\u53ef\u6eaf\u6e90\u3002\n\n"
                        + "\u3010\u622a\u5c4f\u7559\u75d5\u3011\u4f60\u622a\u5c4f\u65f6\u5bf9\u65b9\u4f1a\u7acb\u5373\u6536\u5230\u9707\u52a8\u63d0\u9192\uff1b\u5bf9\u65b9\u622a\u5c4f\u65f6\u4f60\u4e5f\u4f1a\u6536\u5230\u63d0\u9192\u3002\n\n"
                        + "\u3010\u7aef\u5230\u7aef\u52a0\u5bc6\u3011\u79c1\u804a\u6d88\u606f\u7ecf E2EE \u52a0\u5bc6\u4f20\u8f93\uff0c\u670d\u52a1\u7aef\u65e6\u6cd5\u89e3\u5bc6\u3002")
                .setPositiveButton("\u77e5\u9053\u4e86", null)
                .show();
    }

    // ---------------- 消息编辑（本人） ----------------
    // ---------------- 小莓 AI 内联助手（聊天里直接问答/总结/翻译） ----------------
    private boolean aiWeb = false;

    private void showAiSheet() {
        androidx.appcompat.app.AlertDialog.Builder b = new androidx.appcompat.app.AlertDialog.Builder(this);
        android.view.View v = getLayoutInflater().inflate(R.layout.dialog_xiaomei_ai, null);
        b.setView(v);
        androidx.appcompat.app.AlertDialog d = b.create();
        TextView answer = v.findViewById(R.id.tv_ai_answer);
        EditText et = v.findViewById(R.id.et_ai);
        Button btnWeb = v.findViewById(R.id.btn_ai_web);
        btnWeb.setOnClickListener(x -> {
            aiWeb = !aiWeb;
            btnWeb.setText(aiWeb ? "联网:开" : "联网:关");
            btnWeb.setTextColor(aiWeb ? 0xFFFF5252 : 0xFF888888);
        });
        v.findViewById(R.id.btn_ai_summary).setOnClickListener(x -> {
            List<Message> local = repo.store().getMessages(key);
            StringBuilder sb = new StringBuilder();
            int n = Math.min(local.size(), 50);
            for (int i = Math.max(0, local.size() - n); i < local.size(); i++) {
                Message m = local.get(i);
                if (m.text == null || m.text.isEmpty()) continue;
                sb.append(m.mine ? "我" : (m.from == null ? "对方" : m.from)).append("：").append(m.text).append("\n");
            }
            List<org.json.JSONObject> msgs = new ArrayList<>();
            org.json.JSONObject u = new org.json.JSONObject();
            try {
                u.put("role", "user");
                u.put("content", "请用要点总结以下聊天记录，控制在150字以内：\n" + sb.toString());
                msgs.add(u);
            } catch (Exception ignored) {}
            askXiaomei(msgs, false, answer);
        });
        v.findViewById(R.id.btn_ai_translate).setOnClickListener(x -> {
            String t = et.getText().toString().trim();
            if (t.isEmpty()) { Toast.makeText(this, "先在输入框写要翻译的内容", Toast.LENGTH_SHORT).show(); return; }
            List<org.json.JSONObject> msgs = new ArrayList<>();
            org.json.JSONObject u = new org.json.JSONObject();
            try {
                u.put("role", "user");
                u.put("content", "请把以下内容翻译为简体中文：\n" + t);
                msgs.add(u);
            } catch (Exception ignored) {}
            askXiaomei(msgs, false, answer);
        });
        v.findViewById(R.id.btn_ai_send).setOnClickListener(x -> {
            String t = et.getText().toString().trim();
            if (t.isEmpty()) return;
            List<org.json.JSONObject> msgs = new ArrayList<>();
            org.json.JSONObject u = new org.json.JSONObject();
            try {
                u.put("role", "user");
                u.put("content", t);
                msgs.add(u);
            } catch (Exception ignored) {}
            askXiaomei(msgs, aiWeb, answer);
        });
        // ---- AI 文生图 ----
        final android.widget.ImageView preview = v.findViewById(R.id.img_ai_preview);
        final android.widget.Button btnSendImg = v.findViewById(R.id.btn_ai_send_img);
        final String[] aiB64 = {null};
        v.findViewById(R.id.btn_ai_image).setOnClickListener(x -> {
            String p = et.getText().toString().trim();
            if (p.isEmpty()) { Toast.makeText(ChatActivity.this, "先在输入框写图片描述", Toast.LENGTH_SHORT).show(); return; }
            answer.setText("小莓正在生成图片…");
            repo.aiImage(p, new MbbmClient.Callback<String>() {
                @Override public void onResult(String b64) {
                    if (b64 == null || b64.isEmpty()) { answer.setText("(图片生成失败)"); return; }
                    aiB64[0] = b64;
                    try {
                        byte[] bytes = android.util.Base64.decode(b64, android.util.Base64.DEFAULT);
                        android.graphics.Bitmap bm = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
                        preview.setImageBitmap(bm);
                        preview.setVisibility(android.view.View.VISIBLE);
                        btnSendImg.setVisibility(android.view.View.VISIBLE);
                        answer.setText("图片已生成，可点「发送图片」发出");
                    } catch (Exception e) { answer.setText("图片解码失败：" + e.getMessage()); }
                }
                @Override public void onError(Exception e) { answer.setText("生成失败：" + e.getMessage()); }
            });
        });
        btnSendImg.setOnClickListener(x -> {
            if (aiB64[0] == null) return;
            repo.sendFile(key, aiB64[0], "image/png", "ai_gen.png", new MbbmClient.Callback<Message>() {
                @Override public void onResult(Message m) {
                    Toast.makeText(ChatActivity.this, "图片已发送", Toast.LENGTH_SHORT).show();
                    d.dismiss();
                }
                @Override public void onError(Exception e) {
                    Toast.makeText(ChatActivity.this, "发送失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        });
        d.show();
    }

    private void askXiaomei(final List<org.json.JSONObject> msgs, final boolean web, final TextView answer) {
        answer.setText("小莓思考中…");
        repo.client().runInBg(() -> {
            try {
                final String ans = repo.client().aiChat(msgs, web);
                repo.client().runOnUi(() -> answer.setText((ans == null || ans.isEmpty()) ? "(小莓暂无回应)" : ans));
            } catch (final Exception e) {
                repo.client().runOnUi(() -> answer.setText("小莓出错了：" + e.getMessage()));
            }
        });
    }

    // ---------------- 群管理：重命名（群主）/ 退出（成员） ----------------
    private void showRenameDialog() {
        final String gid = key.substring(2);
        final EditText et = new EditText(this);
        et.setText(title);
        et.setSelection(et.getText().length());
        new AlertDialog.Builder(this)
                .setTitle("群重命名")
                .setView(et)
                .setPositiveButton("确定", (d, w) -> {
                    String n = et.getText().toString().trim();
                    if (n.isEmpty()) return;
                    repo.renameGroup(gid, n, new MbbmClient.Callback<Boolean>() {
                        @Override
                        public void onResult(Boolean ok) {
                            title = n;
                            if (tvName != null) tvName.setText(n);
                            Toast.makeText(ChatActivity.this, "已重命名", Toast.LENGTH_SHORT).show();
                        }

                        @Override
                        public void onError(Exception e) {
                            Toast.makeText(ChatActivity.this, "重命名失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                        }
                    });
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void confirmLeaveGroup() {
        new AlertDialog.Builder(this)
                .setTitle("退出群聊")
                .setMessage("确定退出该群聊吗？")
                .setPositiveButton("退出", (d, w) -> {
                    final String gid = key.substring(2);
                    repo.leaveGroup(gid, new MbbmClient.Callback<Boolean>() {
                        @Override
                        public void onResult(Boolean ok) {
                            Toast.makeText(ChatActivity.this, "已退出群聊", Toast.LENGTH_SHORT).show();
                            finish();
                        }

                        @Override
                        public void onError(Exception e) {
                            Toast.makeText(ChatActivity.this, "退出失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                        }
                    });
                })
                .setNegativeButton("取消", null)
                .show();
    }

    // ---------------- 消息编辑（本人） ----------------
    private void showEditDialog(final Message m) {
        final EditText et = new EditText(this);
        et.setText(m.text);
        et.setSelection(et.getText().length());
        new AlertDialog.Builder(this)
                .setTitle("编辑消息")
                .setView(et)
                .setPositiveButton("发送", (d, w) -> {
                    String t = et.getText().toString().trim();
                    if (t.isEmpty()) return;
                    repo.editMessage(m.id, t, m.enc, new com.mbbm.im.api.MbbmClient.Callback<Message>() {
                        @Override
                        public void onResult(Message msg) { refresh(); }
                        @Override
                        public void onError(Exception e) {
                            Toast.makeText(ChatActivity.this, "编辑失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                        }
                    });
                })
                .setNegativeButton("取消", null)
                .show();
    }

    // ---------------- 编辑历史（v1.14.0：查看某条消息的编辑记录） ----------------
    private void showEditHistory(final Message m) {
        final String tk = com.mbbm.im.api.MbbmClient.get().getToken();
        if (tk == null || tk.isEmpty()) {
            Toast.makeText(this, "未登录，无法查看编辑历史", Toast.LENGTH_SHORT).show();
            return;
        }
        new Thread(() -> {
            try {
                org.json.JSONObject r = com.mbbm.im.net.ApiClient.getMessageEdits(tk, m.id);
                org.json.JSONArray arr = r.optJSONArray("edits");
                StringBuilder sb = new StringBuilder();
                if (arr != null && arr.length() > 0) {
                    java.text.SimpleDateFormat sdf = new java.text.SimpleDateFormat("MM-dd HH:mm", java.util.Locale.CHINA);
                    for (int i = 0; i < arr.length(); i++) {
                        org.json.JSONObject e = arr.optJSONObject(i);
                        if (e == null) continue;
                        String t = e.optString("text", "");
                        long ts = e.optLong("ts", 0);
                        sb.append("• ").append(t);
                        if (ts > 0) sb.append("  (").append(sdf.format(new java.util.Date(ts))).append(")");
                        sb.append("\n");
                    }
                } else {
                    sb.append("暂无编辑记录");
                }
                final String text = sb.toString();
                runOnUiThread(() -> new AlertDialog.Builder(ChatActivity.this)
                        .setTitle("编辑历史").setMessage(text).setPositiveButton("关闭", null).show());
            } catch (Exception e) {
                final String err = e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChatActivity.this,
                        "加载失败：" + (err == null ? e.getClass().getSimpleName() : err), Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    // ---------------- 群成员管理（群主） ----------------
    private void showGroupMembers() {
        final String gid = key.substring(2);
        repo.client().runInBg(() -> {
            try {
                MbbmClient.GroupInfo g = null;
                for (MbbmClient.GroupInfo x : repo.client().getGroups()) {
                    if (gid.equalsIgnoreCase(x.id)) { g = x; break; }
                }
                if (g == null) return;
                final MbbmClient.GroupInfo grp = g;
                final String me = repo.client().getPin();
                repo.client().runOnUi(() -> buildGroupMemberDialog(grp, me));
            } catch (Exception e) {
                repo.client().runOnUi(() -> Toast.makeText(ChatActivity.this, "加载失败：" + e.getMessage(), Toast.LENGTH_SHORT).show());
            }
        });
    }

    private void buildGroupMemberDialog(MbbmClient.GroupInfo g, String me) {
        final boolean owner = me != null && me.equalsIgnoreCase(g.owner);
        final ArrayList<String> list = new ArrayList<>(g.members);
        String[] arr = list.toArray(new String[0]);
        AlertDialog.Builder b = new AlertDialog.Builder(this);
        b.setTitle("群成员（" + list.size() + "）" + (owner ? " · 群主" : ""));
        b.setItems(arr, (d, which) -> {
            String pin = list.get(which);
            if (owner && !pin.equalsIgnoreCase(me)) transferOrKick(pin);
            else Toast.makeText(ChatActivity.this, "PIN：" + pin, Toast.LENGTH_SHORT).show();
        });
        if (owner) b.setPositiveButton("添加成员", (d, w) -> promptAddMember());
        b.setNegativeButton("关闭", null);
        b.show();
    }

    private void transferOrKick(final String pin) {
        final String gid = key.substring(2);
        new AlertDialog.Builder(this)
                .setTitle("群成员：" + pin)
                .setItems(new String[]{"转让群主", "移除成员"}, (d, w) -> {
                    try {
                        if (w == 0) repo.client().transferGroup(gid, pin);
                        else repo.client().removeGroupMember(gid, pin);
                        Toast.makeText(ChatActivity.this, "已操作", Toast.LENGTH_SHORT).show();
                        showGroupMembers();
                    } catch (Exception e) {
                        Toast.makeText(ChatActivity.this, "失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                    }
                }).show();
    }

    private void promptAddMember() {
        final EditText et = new EditText(this);
        new AlertDialog.Builder(this)
                .setTitle("添加成员")
                .setMessage("输入对方 PIN")
                .setView(et)
                .setPositiveButton("添加", (d, w) -> {
                    String p = et.getText().toString().trim().toUpperCase();
                    if (p.isEmpty()) return;
                    try {
                        ArrayList<String> one = new ArrayList<>();
                        one.add(p);
                        repo.client().addGroupMembers(key.substring(2), one);
                        Toast.makeText(ChatActivity.this, "已添加", Toast.LENGTH_SHORT).show();
                        showGroupMembers();
                    } catch (Exception e) {
                        Toast.makeText(ChatActivity.this, "失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void showQuickPhrases() {
        final String[] phrases = {
                "收到，谢谢！",
                "好的，没问题 👍",
                "稍等，我确认一下",
                "在忙，晚点回复你",
                "方便语音吗？",
                "这个方案可以，就这么定",
                "麻烦发我一下资料",
                "明白了，我处理"
        };
        new android.app.AlertDialog.Builder(this)
                .setTitle("快捷短语")
                .setItems(phrases, (d, which) -> {
                    etInput.setText(phrases[which]);
                    etInput.setSelection(phrases[which].length());
                    doSend();
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void pickImage() {
        Intent i = new Intent(Intent.ACTION_GET_CONTENT);
        i.setType("image/*");
        startActivityForResult(Intent.createChooser(i, "选择图片"), REQ_PICK);
    }

    private void openViewer(String url) {
        Intent it = new Intent(this, ImageViewerActivity.class);
        // v1.39.0：E2EE 图片走字节模式（按消息 id 解密），普通图片保持 URL 加载
        if (url != null && url.startsWith("mbbm-enc://")) {
            String id = url.substring("mbbm-enc://".length());
            it.putExtra(ImageViewerActivity.EXTRA_ENC_MSG_ID, id);
        }
        it.putExtra(ImageViewerActivity.EXTRA_URL, url);
        startActivity(it);
    }

    /** v1.41.0：E2EE 多图——把消息 id 数组同时作为占位 URL 与逐项解密来源传给看图器。 */
    private void openViewerEx(String url, String[] encIds, int index) {
        if (encIds == null || encIds.length == 0) {
            openViewer(url);
            return;
        }
        Intent it = new Intent(this, ImageViewerActivity.class);
        it.putExtra(ImageViewerActivity.EXTRA_URLS, encIds);
        it.putExtra(ImageViewerActivity.EXTRA_ENC_MSG_IDS, encIds);
        it.putExtra(ImageViewerActivity.EXTRA_INDEX, UxLogic.clampIndex(index, encIds.length));
        startActivity(it);
    }

    /** v1.41.0：一般文件点击——E2EE 文件先告知用户会解密导出，再保存并用系统应用打开。 */
    private void openFile(Message m) {
        if (m == null) return;
        final String name = safeFileName(repo.openFileName(m));
        if (m.encFile) {
            new AlertDialog.Builder(this)
                    .setTitle("打开加密文件")
                    .setMessage("将用会话密钥解密并保存到本机“下载/MBBM”后打开：\n" + name)
                    .setPositiveButton("解密并打开", (d, w) -> saveAndOpen(m, name))
                    .setNegativeButton("取消", null)
                    .show();
        } else {
            saveAndOpen(m, name);
        }
    }

    private static String safeFileName(String raw) {
        return UxLogic.safeFileName(raw);
    }

    private void saveAndOpen(Message m, String name) {
        MbbmClient.get().runInBg(() -> {
            try {
                byte[] plain = repo.openFileBytes(m);
                String mime = (m.mime == null || m.mime.isEmpty())
                        ? "application/octet-stream" : m.mime;
                Uri uri;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    v.put(MediaStore.Downloads.MIME_TYPE, mime);
                    v.put(MediaStore.Downloads.RELATIVE_PATH,
                            Environment.DIRECTORY_DOWNLOADS + "/MBBM");
                    uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new IllegalStateException("无法创建下载记录");
                    try (OutputStream os = getContentResolver().openOutputStream(uri)) {
                        if (os == null) throw new IllegalStateException("无法写入下载文件");
                        os.write(plain);
                    }
                } else {
                    File dir = new File(getFilesDir(), "downloads");
                    if (!dir.exists() && !dir.mkdirs()) throw new IllegalStateException("无法创建下载目录");
                    File f = new File(dir, name);
                    try (FileOutputStream os = new FileOutputStream(f)) { os.write(plain); }
                    uri = FileProvider.getUriForFile(this, "com.mbbm.im.fileprovider", f);
                }
                Intent target = new Intent(Intent.ACTION_VIEW);
                target.setDataAndType(uri, mime);
                target.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> {
                    try {
                        startActivity(target);
                    } catch (Exception e) {
                        Toast.makeText(this, "没有可打开此文件的应用", Toast.LENGTH_SHORT).show();
                    }
                });
            } catch (Exception e) {
                final String msg = e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, "文件打开失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        });
    }

    @Override
    protected void onActivityResult(int req, int res, Intent data) {
        super.onActivityResult(req, res, data);
        if (req == REQ_PICK && res == RESULT_OK && data != null && data.getData() != null) {
            Uri uri = data.getData();
            try {
                Bitmap bm = MediaStore.Images.Media.getBitmap(getContentResolver(), uri);
                int w = bm.getWidth(), h = bm.getHeight();
                float scale = Math.min(1f, 1024f / Math.max(w, h));
                Bitmap out = Bitmap.createScaledBitmap(bm, (int) (w * scale), (int) (h * scale), true);
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                out.compress(Bitmap.CompressFormat.JPEG, 80, baos);
                String b64 = android.util.Base64.encodeToString(baos.toByteArray(), android.util.Base64.NO_WRAP);
                final String fname = "IMG_" + System.currentTimeMillis() + ".jpg";
                // v1.48.0：与文本/语音路径一致——发送前快照引用并立即清理。
                // 原实现只在成功 onResult 里 clearReply：上传失败引用条会残留并污染下一条文字消息，
                // 且上传期间新设的引用会被旧请求的回调误清。
                final String rid = pendingReply != null ? pendingReply.id : null;
                final String rsen = pendingReply != null ? (pendingReply.mine ? "我" : (pendingReply.from != null ? pendingReply.from : "对方")) : null;
                final String rtxt = pendingReply != null ? (pendingReply.text != null ? pendingReply.text : "") : null;
                clearReply();
                repo.sendFile(key, b64, "image/jpeg", fname, rid, rsen, rtxt,
                        new com.mbbm.im.api.MbbmClient.Callback<Message>() {
                            @Override
                            public void onResult(Message m) {
                                scrollBottom();
                            }

                            @Override
                            public void onError(Exception e) {
                                Toast.makeText(ChatActivity.this, "发送失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                            }
                        });
            } catch (Exception e) {
                Toast.makeText(this, "图片读取失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
            }
        }
    }

    // ---------------- 语音录制（按住说话） ----------------

    private boolean onVoiceTouch(View v, MotionEvent e) {
        switch (e.getAction()) {
            case MotionEvent.ACTION_DOWN:
                voiceCancel = false;
                startRecording();
                return true;
            case MotionEvent.ACTION_MOVE:
                if (e.getY() < -80) {
                    if (!voiceCancel) {
                        voiceCancel = true;
                        if (tvVoiceStatus != null)
                            tvVoiceStatus.setText("松开 取消");
                    }
                } else {
                    if (voiceCancel) {
                        voiceCancel = false;
                        if (tvVoiceStatus != null)
                            tvVoiceStatus.setText("松开发送 · 上滑取消");
                    }
                }
                return true;
            case MotionEvent.ACTION_UP:
                if (voiceCancel) cancelRecording();
                else stopAndSendVoice();
                return true;
            case MotionEvent.ACTION_CANCEL:
                cancelRecording();
                return true;
        }
        return false;
    }

    private void startRecording() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.RECORD_AUDIO}, 200);
            Toast.makeText(this, "请授权麦克风后重试", Toast.LENGTH_SHORT).show();
            return;
        }
        // v1.38.0 幂等保护：授权回调自动开录后，用户再次按住会走到这里；
        // 先把授权那次未发送的旧会话释放（不发送、不打扰），避免 MediaRecorder 重复 prepare 崩溃。
        if (recorder != null) {
            try {
                recorder.stop();
            } catch (Exception ignored) {
            }
            try {
                recorder.release();
            } catch (Exception ignored) {
            }
            recorder = null;
            if (voiceFile != null) voiceFile.delete();
        }
        try {
            voiceFile = new File(getCacheDir(), "voice_" + System.currentTimeMillis() + ".amr");
            recorder = new MediaRecorder();
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
            recorder.setOutputFormat(MediaRecorder.OutputFormat.AMR_NB);
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AMR_NB);
            recorder.setOutputFile(voiceFile.getAbsolutePath());
            recorder.prepare();
            recorder.start();
            voiceStartTs = System.currentTimeMillis();
            showVoiceOverlay(false);
        } catch (Exception ex) {
            Toast.makeText(this, "录音失败：" + ex.getMessage(), Toast.LENGTH_SHORT).show();
            recorder = null;
        }
    }

    private void stopAndSendVoice() {
        if (recorder == null) return;
        hideVoiceOverlay();
        try {
            recorder.stop();
        } catch (Exception ignored) {
        }
        try {
            recorder.release();
        } catch (Exception ignored) {
        }
        recorder = null;
        long dur = (System.currentTimeMillis() - voiceStartTs) / 1000;
        if (voiceFile == null || !voiceFile.exists() || dur < 1) {
            if (voiceFile != null) voiceFile.delete();
            Toast.makeText(this, "录音太短", Toast.LENGTH_SHORT).show();
            return;
        }
        try {
            FileInputStream fis = new FileInputStream(voiceFile);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = fis.read(buf)) > 0) bos.write(buf, 0, n);
            fis.close();
            String b64 = android.util.Base64.encodeToString(bos.toByteArray(), android.util.Base64.NO_WRAP);
            final String localPath = voiceFile.getAbsolutePath();
            final int fdur = (int) dur;
            final String rid = pendingReply != null ? pendingReply.id : null;
            final String rsen = pendingReply != null ? (pendingReply.mine ? "我" : pendingReply.from) : null;
            final String rtxt = pendingReply != null ? pendingReply.text : null;
            clearReply();
            repo.sendVoice(key, b64, fdur, localPath, rid, rsen, rtxt, new com.mbbm.im.api.MbbmClient.Callback<Message>() {
                @Override
                public void onResult(Message m) {
                    scrollBottom();
                }

                @Override
                public void onError(Exception ex) {
                    Toast.makeText(ChatActivity.this, "发送失败：" + ex.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        } catch (Exception ex) {
            Toast.makeText(this, "发送失败：" + ex.getMessage(), Toast.LENGTH_SHORT).show();
        }
    }

    private void cancelRecording() {
        hideVoiceOverlay();
        if (recorder != null) {
            try {
                recorder.stop();
            } catch (Exception ignored) {
            }
            try {
                recorder.release();
            } catch (Exception ignored) {
            }
            recorder = null;
        }
        if (voiceFile != null) voiceFile.delete();
        Toast.makeText(this, "已取消", Toast.LENGTH_SHORT).show();
    }

    /** 录音浮层：程序化构建居中卡片（麦克风 + 秒数 + 状态），随录音显示。 */
    private void showVoiceOverlay(boolean cancelArmed) {
        View rootView = findViewById(R.id.root);
        if (rootView == null) return;
        hideVoiceOverlay();
        FrameLayout rootF = (FrameLayout) rootView;
        float d = getResources().getDisplayMetrics().density;

        // 全屏半透明遮罩（拦截触摸，避免误点聊天）
        View mask = new View(this);
        mask.setBackgroundColor(0x66000000);
        mask.setLayoutParams(new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        // 卡片容器居中
        FrameLayout card = new FrameLayout(this);
        int cardW = (int) (200 * d);
        FrameLayout.LayoutParams clp = new FrameLayout.LayoutParams(cardW, FrameLayout.LayoutParams.WRAP_CONTENT,
                android.view.Gravity.CENTER);
        card.setLayoutParams(clp);
        card.setBackgroundResource(R.drawable.bg_voice_overlay);
        card.setPadding((int) (16 * d), (int) (20 * d), (int) (16 * d), (int) (20 * d));

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setGravity(android.view.Gravity.CENTER_HORIZONTAL);
        LinearLayout.LayoutParams colLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        col.setLayoutParams(colLp);

        TextView mic = new TextView(this);
        mic.setText("🎤");
        mic.setTextSize(34);
        mic.setTextColor(0xFFFFFFFF);
        mic.setGravity(android.view.Gravity.CENTER);
        col.addView(mic);

        tvVoiceSec = new TextView(this);
        tvVoiceSec.setText("0″");
        tvVoiceSec.setTextSize(30);
        tvVoiceSec.setTextColor(ThemeColors.danger(this));
        tvVoiceSec.setTypeface(tvVoiceSec.getTypeface(), android.graphics.Typeface.BOLD);
        tvVoiceSec.setGravity(android.view.Gravity.CENTER);
        LinearLayout.LayoutParams secLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        secLp.topMargin = (int) (6 * d);
        tvVoiceSec.setLayoutParams(secLp);
        col.addView(tvVoiceSec);

        tvVoiceStatus = new TextView(this);
        tvVoiceStatus.setText("松开发送 · 上滑取消");
        tvVoiceStatus.setTextSize(13);
        tvVoiceStatus.setTextColor(ThemeColors.dim(this));
        tvVoiceStatus.setGravity(android.view.Gravity.CENTER);
        LinearLayout.LayoutParams stLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        stLp.topMargin = (int) (10 * d);
        tvVoiceStatus.setLayoutParams(stLp);
        col.addView(tvVoiceStatus);

        card.addView(col);
        rootF.addView(mask);
        rootF.addView(card);

        // 秒数实时递增
        final long start = System.currentTimeMillis();
        voiceTick = () -> {
            long sec = (System.currentTimeMillis() - start) / 1000 + 1;
            if (tvVoiceSec != null) tvVoiceSec.setText(sec + "″");
        };
        voiceTicker.postDelayed(voiceTick, 1000);

        voiceOverlay = card;
        card.setTag(mask); // 挂遮罩引用，便于 hide 一并移除
    }

    private void hideVoiceOverlay() {
        if (voiceTicker != null && voiceTick != null) voiceTicker.removeCallbacks(voiceTick);
        voiceTick = null;
        if (voiceOverlay == null) return;
        View rootView = findViewById(R.id.root);
        if (rootView instanceof FrameLayout) {
            FrameLayout rootF = (FrameLayout) rootView;
            Object m = voiceOverlay.getTag();
            if (m instanceof View) rootF.removeView((View) m);
            rootF.removeView(voiceOverlay);
        }
        voiceOverlay = null;
        tvVoiceSec = null;
        tvVoiceStatus = null;
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] res) {
        super.onRequestPermissionsResult(req, perms, res);
        // v1.38.0：首次按住说话弹出授权框、用户点「允许」后自动开始录音，无需再松手重按
        if (com.mbbm.im.util.PermissionAutoRetryLogic.shouldAutoStart(req, res, PackageManager.PERMISSION_GRANTED)) {
            startRecording();
        }
    }

    // ---------------- 表情回应 ----------------

    @Override
    public void onReactionToggle(Message m, String emoji) {
        // 经后端聚合（toggle 本人回应），由 onReactions 回写本地并刷新
        repo.reactMessage(m.id, emoji, null);
    }

    @Override
    public void onReactions(String messageId, String reactionsJson) {
        adapter.updateReactions(messageId, reactionsJson);
    }

    private void showReactionPicker(Message m) {
        GridView gv = new GridView(this);
        gv.setNumColumns(5);
        gv.setPadding(16, 16, 16, 16);
        gv.setAdapter(new android.widget.ArrayAdapter<>(this, android.R.layout.simple_list_item_1, REACTIONS) {
            @Override
            public View getView(int position, View convertView, ViewGroup parent) {
                TextView tv = (TextView) super.getView(position, convertView, parent);
                tv.setTextSize(26);
                tv.setGravity(Gravity.CENTER);
                return tv;
            }
        });
        AlertDialog d = new AlertDialog.Builder(this).setTitle("添加回应").setView(gv).setNegativeButton("取消", null).create();
        gv.setOnItemClickListener((p, v, pos, id) -> {
            String emoji = REACTIONS[pos];
            repo.reactMessage(m.id, emoji, null); // 经后端聚合
            d.dismiss();
        });
        d.show();
    }

    // ---------------- 转发 ----------------

    private void showForwardDialog(Message m) {
        List<Conversation> convs = repo.getConversations();
        List<Conversation> targets = new ArrayList<>();
        for (Conversation c : convs) if (!c.key.equals(key)) targets.add(c);
        if (targets.isEmpty()) {
            Toast.makeText(this, "暂无可转发的会话", Toast.LENGTH_SHORT).show();
            return;
        }
        String[] names = new String[targets.size()];
        for (int i = 0; i < targets.size(); i++) names[i] = targets.get(i).title;
        new AlertDialog.Builder(this).setTitle("转发到").setItems(names, (d, w) -> {
            Conversation t = targets.get(w);
            repo.forward(t.key, m, new com.mbbm.im.api.MbbmClient.Callback<Message>() {
                @Override
                public void onResult(Message r) {
                    Toast.makeText(ChatActivity.this, "已转发到 " + t.title, Toast.LENGTH_SHORT).show();
                }

                @Override
                public void onError(Exception e) {
                    Toast.makeText(ChatActivity.this, "转发失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        }).setNegativeButton("取消", null).show();
    }

    // ---------------- 导航 ----------------

    private void scrollBottom() {
        if (adapter.getItemCount() > 0)
            rv.scrollToPosition(adapter.getItemCount() - 1);
    }

    /** v1.15.0：全局搜索跳转 → 定位并高亮指定消息（若已加载进当前会话历史）。 */
    private void jumpToMessage(String id) {
        int pos = adapter.findPosition(id);
        if (pos >= 0) {
            adapter.setHighlight(id);
            rv.scrollToPosition(pos);
            rv.postDelayed(() -> rv.smoothScrollToPosition(pos), 60);
        }
    }

    private boolean isAtBottom() {
        LinearLayoutManager lm = (LinearLayoutManager) rv.getLayoutManager();
        if (lm == null) return true;
        return lm.findLastVisibleItemPosition() >= adapter.getItemCount() - 1;
    }

    private void showPill(int count) {
        newMsgPill.setText("↓ " + count + " 条新消息");
        newMsgPill.setVisibility(View.VISIBLE);
    }

    private void hidePill() {
        newMsgPill.setVisibility(View.GONE);
    }

    private void refresh() {
        repo.openConversation(key, this, new com.mbbm.im.api.MbbmClient.Callback<List<Message>>() {
            @Override
            public void onResult(List<Message> list) {
                adapter.setData(list);
                if (searching) tvSearchCount.setText(adapter.matchCount() + " 条");
            }

            @Override
            public void onError(Exception e) {
            }
        });
    }

    // ---------------- ChatListener ----------------

    @Override
    public void onNewMessage(Message m) {
        boolean atBottom = isAtBottom();
        adapter.add(m);
        if (atBottom) {
            scrollBottom();
            newCount = 0;
            hidePill();
        } else {
            newCount++;
            showPill(newCount);
        }
    }

    @Override
    public void onReceipt(String messageId) {
        // v1.30.0：对端已读回执已在 repo 落 store，仅局部刷新该气泡（双勾变红），
        // 不再整会话重拉历史 + 整表重建（旧实现造成列表闪跳 + 多余网络/D1 请求）。
        adapter.markReadLocal(messageId);
    }

    @Override
    public void onTyping(String from, boolean isTyping) {
        boolean relevant = isGroup || (from != null && from.equalsIgnoreCase(key.substring(2)));
        if (!relevant) return;
        if (typingReset != null) handler.removeCallbacks(typingReset);
        if (isTyping) {
            tvSub.setText(isGroup ? "有人正在输入…" : "正在输入…");
            typingReset = () -> updatePeerStatus();
            handler.postDelayed(typingReset, 3000);
        } else {
            updatePeerStatus();
        }
    }

    /** 单聊副标题：对方实时在线状态 + 个性签名（来自 bootstrap 快照与 presence 推送）。群聊/小莓回退默认文案。 */
    private void updatePeerStatus() {
        if (isGroup || key == null || key.startsWith("ai:")) {
            tvSub.setText(isGroup ? "群聊" : "单聊");
            return;
        }
        com.mbbm.im.model.User u = repo.getContact(key.substring(2));
        if (u == null) { tvSub.setText("单聊"); return; }
        String s;
        if (u.online) {
            if ("away".equals(u.status)) s = "离开";
            else if ("busy".equals(u.status)) s = "忙碌";
            else s = "在线";
        } else {
            s = "离线";
        }
        if (u.personalMsg != null && !u.personalMsg.isEmpty()) s += " · " + u.personalMsg;
        tvSub.setText(s);
    }

    @Override
    public void onRecalled(String id) {
        // v1.30.0：撤回已在 repo 落 store（灰条语义），仅局部刷新单行，避免整表重建闪跳。
        adapter.markRecalledLocal(id);
    }

    @Override
    public void onMessageFailed(String id) {
        // v1.46.0：失败不再移除气泡——输入框已清空，移除等于永久丢消息。
        adapter.markStatusLocal(id, Message.STATUS_FAILED);
        Toast.makeText(this, "发送失败，点击气泡下的「发送失败」重发", Toast.LENGTH_SHORT).show();
    }

    @Override
    public void onMessageResending(String id) {
        adapter.markStatusLocal(id, Message.STATUS_SENDING);
    }

    @Override
    public void onMessageSucceeded(String tmpId, Message real) {
        adapter.replaceById(tmpId, real);
    }

    /** v1.46.0：重发失败消息；文本复用原 clientId，附件因原始字节不持久化而给出明确提示。 */
    private void retrySend(String id) {
        Message m = adapter.findMessageById(id);
        if (m == null || m.status != Message.STATUS_FAILED) return;
        repo.resendFailed(key, id, new com.mbbm.im.api.MbbmClient.Callback<Message>() {
            @Override
            public void onResult(Message r) {
                // 成功态由 onMessageSucceeded 统一刷新，这里不再重复 notify。
            }

            @Override
            public void onError(Exception e) {
                runOnUiThread(() -> Toast.makeText(ChatActivity.this,
                        e != null && e.getMessage() != null ? e.getMessage() : "重发失败", Toast.LENGTH_SHORT).show());
            }
        });
    }

    // ---------------- 引用跳转 ----------------

    @Override
    public void onQuoteClick(String messageId) {
        int pos = adapter.findPositionById(messageId);
        if (pos >= 0) {
            rv.scrollToPosition(pos);
            rv.postDelayed(() -> rv.smoothScrollToPosition(pos), 50);
        }
    }

    // ---------------- 长按菜单 ----------------

    @Override
    public void onLongClick(Message m, View anchor) {
        PopupMenu pm = new PopupMenu(this, anchor);
        pm.getMenu().add(0, 1, 0, "复制");
        pm.getMenu().add(0, 4, 0, "回复");
        pm.getMenu().add(0, 6, 0, "转发");
        pm.getMenu().add(0, 5, 0, "回应");
        if (m.mine && (System.currentTimeMillis() - m.ts) < 2 * 60 * 1000) {
            pm.getMenu().add(0, 2, 0, "撤回");
        }
        if (com.mbbm.im.util.MessageEditPolicy.canShowEdit(m.mine, m.kind)) {
            pm.getMenu().add(0, 8, 0, "编辑");
        }
        pm.getMenu().add(0, 3, 0, "删除");
        pm.getMenu().add(0, 16, 0, "焚毁");
        if (m.mine || m.edited) {
            pm.getMenu().add(0, 14, 0, "编辑历史");
        }
        if (m.mine && m.readBy != null && !m.readBy.isEmpty()) {
            pm.getMenu().add(0, 15, 0, "已读详情");
        }
        pm.getMenu().add(0, 7, 0, "多选");
        boolean hasText = m.text != null && !m.text.trim().isEmpty();
        if (hasText) {
            pm.getMenu().add(0, 17, 0, "翻译");
            pm.getMenu().add(0, 18, 0, "润色");
            pm.getMenu().add(0, 19, 0, "AI 总结");
            pm.getMenu().add(0, 20, 0, "AI 回复");
        }
        pm.setOnMenuItemClickListener(item -> {
            int id = item.getItemId();
            if (id == 1) {
                ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
                cm.setText("file".equals(m.kind) || "voice".equals(m.kind) ? m.fileName : m.text);
                Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show();
            } else if (id == 2) {
                repo.revoke(m.id, new com.mbbm.im.api.MbbmClient.Callback<Boolean>() {
                    @Override
                    public void onResult(Boolean ok) {
                        // v1.48.0：撤回成功后本端气泡立即收敛为灰条，不等 SSE 回投往返，
                        // 避免用户以为撤回失败而重复操作（与 burnMessage 主动 refresh 同语义）。
                        if (Boolean.TRUE.equals(ok)) adapter.markRecalledLocal(m.id);
                        Toast.makeText(ChatActivity.this, "已撤回", Toast.LENGTH_SHORT).show();
                    }

                    @Override
                    public void onError(Exception e) {
                        Toast.makeText(ChatActivity.this, "撤回失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                    }
                });
            } else if (id == 3) {
                repo.deleteSelf(m.id, new com.mbbm.im.api.MbbmClient.Callback<Boolean>() {
                    @Override
                    public void onResult(Boolean ok) { refresh(); }
                    @Override
                    public void onError(Exception e) {
                        Toast.makeText(ChatActivity.this, "删除失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                    }
                });
            } else if (id == 8) {
                showEditDialog(m);
            } else if (id == 4) {
                setReply(m);
            } else if (id == 5) {
                showReactionPicker(m);
            } else if (id == 6) {
                showForwardDialog(m);
            } else if (id == 7) {
                enterSelectMode(m);
            } else if (id == 14) {
                showEditHistory(m);
            } else if (id == 15) {
                showReadDetail(m);
            } else if (id == 16) {
                showBurnConfirm(m);
            } else if (id == 17) {
                showMsgAiSheet(m, "translate");
            } else if (id == 18) {
                showMsgAiSheet(m, "polish");
            } else if (id == 19) {
                showMsgAiSheet(m, "summary");
            } else if (id == 20) {
                showAiReplyDialog(m);
            }
            return true;
        });
        pm.show();
    }

    /** 已读详情：长按菜单「已读详情」→ 弹窗列出已读成员（PIN→昵称，排除本人）。 */
    private void showReadDetail(Message m) {
        String me = com.mbbm.im.api.MbbmClient.get().getPin();
        boolean isGroup = m.groupId != null && !m.groupId.isEmpty();
        List<String> lines = new ArrayList<>();
        for (String p : m.readBy) {
            if (p == null || p.isEmpty()) continue;
            if (me != null && me.equalsIgnoreCase(p)) continue; // 排除自己
            User u = repo.getContact(p);
            String name = (u != null) ? u.displayName() : p;
            lines.add("✓  " + name);
        }
        String title = isGroup ? ("已读（" + lines.size() + "人）") : "已读详情";
        if (lines.isEmpty()) {
            new AlertDialog.Builder(this).setTitle(title)
                    .setMessage(isGroup ? "暂无其他成员已读" : "对方尚未已读")
                    .setPositiveButton("知道了", null).show();
            return;
        }
        new AlertDialog.Builder(this).setTitle(title)
                .setItems(lines.toArray(new String[0]), null)
                .setPositiveButton("知道了", null).show();
    }

    /** 主动焚毁单条：二次确认后调 /api/message/burn，本地立即移除（burn 事件不含自己）。 */
    private void showBurnConfirm(Message m) {
        new AlertDialog.Builder(this)
                .setTitle("焚毁消息")
                .setMessage("将立即删除该条消息（双方均不可见），此操作不可恢复。是否继续？")
                .setPositiveButton("焚毁", (d, w) -> burnMessage(m))
                .setNegativeButton("取消", null)
                .show();
    }

    // ---------------- AI 智能回复（v1.38.0：长按 → 3 条一键发送候选） ----------------
    private void showAiReplyDialog(final Message m) {
        final String tk = com.mbbm.im.api.MbbmClient.get().getToken();
        if (tk == null || tk.isEmpty()) {
            Toast.makeText(this, "未登录，无法使用智能回复", Toast.LENGTH_SHORT).show();
            return;
        }
        final androidx.appcompat.app.AlertDialog loading = new androidx.appcompat.app.AlertDialog.Builder(this)
                .setTitle("小莓智能回复")
                .setMessage("正在生成 3 条回复建议…")
                .setCancelable(false)
                .show();
        new Thread(() -> {
            try {
                final List<String> sugs = com.mbbm.im.net.ApiClient.aiAutoreply(tk, m.text, "自然友好");
                repo.client().runOnUi(() -> {
                    loading.dismiss();
                    if (sugs.isEmpty()) {
                        Toast.makeText(ChatActivity.this, "暂无可用的回复建议", Toast.LENGTH_SHORT).show();
                        return;
                    }
                    new AlertDialog.Builder(ChatActivity.this)
                            .setTitle("选择回复")
                            .setItems(sugs.toArray(new CharSequence[0]), (d, w) -> sendSmartReply(sugs.get(w)))
                            .setNegativeButton("取消", null)
                            .show();
                });
            } catch (final Exception e) {
                repo.client().runOnUi(() -> {
                    loading.dismiss();
                    Toast.makeText(ChatActivity.this, "智能回复失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                });
            }
        }).start();
    }

    private void sendSmartReply(String suggested) {
        repo.send(key, suggested, new com.mbbm.im.api.MbbmClient.Callback<Message>() {
            @Override
            public void onResult(Message r) {
            }

            @Override
            public void onError(Exception e) {
                Toast.makeText(ChatActivity.this, "发送失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void burnMessage(Message m) {
        final String token = com.mbbm.im.api.MbbmClient.get().getToken();
        if (token == null) { Toast.makeText(this, "未登录", Toast.LENGTH_SHORT).show(); return; }
        new Thread(() -> {
            try {
                com.mbbm.im.net.ApiClient.burnMessage(token, m.id);
                repo.store().deleteMsg(m.id); // 本地立即移除（服务端 burn 事件不含自己）
                runOnUiThread(() -> { refresh(); Toast.makeText(ChatActivity.this, "已焚毁", Toast.LENGTH_SHORT).show(); });
            } catch (Exception e) {
                final String msg = (e.getMessage() == null) ? "未知错误" : e.getMessage();
                runOnUiThread(() -> Toast.makeText(ChatActivity.this, "焚毁失败：" + msg, Toast.LENGTH_SHORT).show());
            }
        }).start();
    }

    /** 消息级小莓 AI：长按消息 → 翻译 / 润色 / 总结。复用 askXiaomei → /api/ai/chat（零后端改动）。 */
    private void showMsgAiSheet(Message m, String mode) {
        if (m.text == null || m.text.trim().isEmpty()) return;
        android.view.View v = getLayoutInflater().inflate(R.layout.dialog_msg_ai, null);
        androidx.appcompat.app.AlertDialog d = new androidx.appcompat.app.AlertDialog.Builder(this).setView(v).create();
        TextView tvOrig = v.findViewById(R.id.tv_orig);
        TextView tvAns = v.findViewById(R.id.tv_ai_answer);
        tvOrig.setText(m.text);
        v.findViewById(R.id.btn_translate).setOnClickListener(x -> { tvAns.setText("小莓思考中…"); askMsgAi(m.text, "translate", tvAns); });
        v.findViewById(R.id.btn_polish).setOnClickListener(x -> { tvAns.setText("小莓思考中…"); askMsgAi(m.text, "polish", tvAns); });
        v.findViewById(R.id.btn_summary).setOnClickListener(x -> { tvAns.setText("小莓思考中…"); askMsgAi(m.text, "summary", tvAns); });
        d.show();
        askMsgAi(m.text, mode, tvAns); // 按打开时的模式先跑一次
    }

    private void askMsgAi(String text, String mode, TextView answer) {
        List<org.json.JSONObject> msgs = new ArrayList<>();
        org.json.JSONObject u = new org.json.JSONObject();
        try {
            u.put("role", "user");
            u.put("content", com.mbbm.im.ai.MsgAiPrompts.buildPrompt(text, mode));
            msgs.add(u);
        } catch (Exception ignored) {}
        askXiaomei(msgs, false, answer);
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (etInput != null) repo.setDraft(key, etInput.getText().toString());
        VoicePlayer.release();
    }

    // ---------------- 双击复制 ----------------

    @Override
    public void onCopy(Message m) {
        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        String text = ("file".equals(m.kind) || "voice".equals(m.kind))
                ? ("[文件] " + (m.fileName != null ? m.fileName : "")) : (m.text != null ? m.text : "");
        cm.setText(text);
        Toast.makeText(this, "已复制", Toast.LENGTH_SHORT).show();
    }

    // ---------------- 多选批量 ----------------

    private void enterSelectMode(Message m) {
        adapter.enterSelectMode();
        adapter.toggleSelect(m.id);
        inputBar.setVisibility(View.GONE);
        selectionBar.setVisibility(View.VISIBLE);
        updateSelCount();
    }

    private void exitSelectMode() {
        adapter.exitSelectMode();
        selectionBar.setVisibility(View.GONE);
        inputBar.setVisibility(View.VISIBLE);
    }

    private void updateSelCount() {
        tvSelCount.setText("已选 " + adapter.selectedCount());
    }

    private void batchCopy() {
        List<Message> sel = adapter.getSelectedMessages();
        if (sel.isEmpty()) return;
        StringBuilder sb = new StringBuilder();
        for (Message m : sel) {
            if (sb.length() > 0) sb.append("\n");
            sb.append("file".equals(m.kind) || "voice".equals(m.kind)
                    ? ("[" + ("voice".equals(m.kind) ? "语音" : "文件") + "] " + (m.fileName != null ? m.fileName : ""))
                    : (m.text != null ? m.text : ""));
        }
        ClipboardManager cm = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        cm.setText(sb.toString());
        Toast.makeText(this, "已复制 " + sel.size() + " 条", Toast.LENGTH_SHORT).show();
    }

    private void batchDelete() {
        final List<Message> sel = adapter.getSelectedMessages();
        if (sel.isEmpty()) return;
        // v1.38.0：批量删除改为服务端同步删除（此前仅删本地缓存，会话重开后消息会"复活"）
        new AlertDialog.Builder(this)
                .setTitle("删除 " + sel.size() + " 条消息")
                .setMessage("将从服务器与本设备同步删除（仅本人视角），其他端不再显示。确定删除？")
                .setPositiveButton("删除", (d, w) -> {
                    final int total = sel.size();
                    final int[] done = {0};
                    for (final Message m : sel) {
                        repo.deleteSelf(m.id, new com.mbbm.im.api.MbbmClient.Callback<Boolean>() {
                            @Override
                            public void onResult(Boolean ok) {
                                repo.store().deleteMsg(m.id);
                                finishOne();
                            }

                            @Override
                            public void onError(Exception e) {
                                // 云端失败则本地兜底删除，避免误以为未删
                                repo.store().deleteMsg(m.id);
                                finishOne();
                            }

                            private void finishOne() {
                                done[0]++;
                                if (done[0] == total) {
                                    exitSelectMode();
                                    refresh();
                                    Toast.makeText(ChatActivity.this, "已删除 " + total + " 条", Toast.LENGTH_SHORT).show();
                                }
                            }
                        });
                    }
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private void batchForward() {
        final List<Message> sel = adapter.getSelectedMessages();
        if (sel.isEmpty()) return;
        List<Conversation> convs = repo.getConversations();
        List<Conversation> targets = new ArrayList<>();
        for (Conversation c : convs) if (!c.key.equals(key)) targets.add(c);
        if (targets.isEmpty()) {
            Toast.makeText(this, "暂无可转发的会话", Toast.LENGTH_SHORT).show();
            return;
        }
        String[] names = new String[targets.size()];
        for (int i = 0; i < targets.size(); i++) names[i] = targets.get(i).title;
        new AlertDialog.Builder(this).setTitle("转发 " + sel.size() + " 条到").setItems(names, (d, w) -> {
            Conversation t = targets.get(w);
            int total = sel.size();
            final int[] done = {0};
            for (Message src : sel) {
                repo.forward(t.key, src, new com.mbbm.im.api.MbbmClient.Callback<Message>() {
                    @Override
                    public void onResult(Message r) {
                        done[0]++;
                        if (done[0] == total) {
                            exitSelectMode();
                            Toast.makeText(ChatActivity.this, "已转发 " + total + " 条到 " + t.title, Toast.LENGTH_SHORT).show();
                        }
                    }

                    @Override
                    public void onError(Exception e) {
                        done[0]++;
                        if (done[0] == total) {
                            exitSelectMode();
                            Toast.makeText(ChatActivity.this, "转发完成（部分失败）", Toast.LENGTH_SHORT).show();
                        }
                    }
                });
            }
        }).setNegativeButton("取消", null).show();
    }

    @Override
    public void onBackPressed() {
        if (adapter.isSelectMode()) {
            exitSelectMode();
            return;
        }
        super.onBackPressed();
    }
}
