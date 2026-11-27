package com.mbbm.im.adapter;

import com.mbbm.im.util.ThemeColors;

import android.graphics.PorterDuff;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.LayoutInflater;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.RelativeLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.recyclerview.widget.RecyclerView;

import com.mbbm.im.R;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.model.Message;
import com.mbbm.im.util.AvatarLoader;
import com.mbbm.im.util.ImageLoader;
import com.mbbm.im.util.VoicePlayer;

import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import java.util.regex.Pattern;

public class MessageAdapter extends RecyclerView.Adapter<RecyclerView.ViewHolder> {
    private static final int VT_MSG = 0;
    private static final int VT_DATE = 1;

    private static class MsgItem {
        Message m;
        boolean grouped;

        MsgItem(Message m, boolean grouped) {
            this.m = m;
            this.grouped = grouped;
        }
    }

    private final List<Object> items = new ArrayList<>();
    private List<Message> fullMessages = new ArrayList<>();
    private String keyword = "";
    private OnMessageAction actionListener;
    private OnImageClick imageClick;
    private OnImageBrowse imageBrowse;
    private OnQuoteClick quoteListener;
    private OnReactionToggle reactionListener;
    private OnCopy copyListener;
    private OnSelectionChanged selectionListener;
    private OnFileBytes fileBytes;
    private OnFileOpen fileOpen;
    private OnRetry retryListener;
    /** v1.40.0：E2EE 语音解密在后台取字节；单线程保证同一时刻只有一次解密在跑。 */
    private static final ExecutorService VOICE_IO = Executors.newSingleThreadExecutor();
    private final AtomicLong voiceSeq = new AtomicLong();

    // 未读分隔线
    private String unreadDividerId;
    private int unreadDividerPos = -1;

    // 多选态
    private boolean selectMode = false;
    private final Set<String> selected = new HashSet<>();

    // 搜索跳转高亮
    private String highlightId = null;

    private final Map<String, VH> boundVH = new HashMap<>();
    private final Set<String> pendingAnim = new HashSet<>();

    public interface OnMessageAction {
        void onLongClick(Message m, View anchor);
    }

    public interface OnImageClick {
        void onImageClick(String url);
    }

    /** v1.41.0：多图查看——E2EE 图片按消息 id 批量传，普通图仍回退单图 URL。 */
    public interface OnImageBrowse {
        void onImageBrowse(String url, String[] encIds, int index);
    }

    public interface OnQuoteClick {
        void onQuoteClick(String messageId);
    }

    public interface OnReactionToggle {
        void onReactionToggle(Message m, String emoji);
    }

    /** 双击气泡复制文字回调。 */
    public interface OnCopy {
        void onCopy(Message m);
    }

    /** 选择态选中数变化回调。 */
    public interface OnSelectionChanged {
        void onSelectionChanged(int count);
    }

    /** v1.39.0：E2EE 文件字节来源——由 Activity 注入，内部从 Repository 取解密字节（零明文落盘）。 */
    public interface OnFileBytes {
        byte[] load(Message m) throws Exception;
    }

    /** v1.41.0：一般文件（非图片/非语音）点击打开——由 Activity 负责导出与系统分享。 */
    public interface OnFileOpen {
        void onFileOpen(Message m);
    }

    /** v1.46.0：发送失败气泡点击重发（复用原 clientId，服务端幂等去重）。 */
    public interface OnRetry {
        void onRetry(String messageId);
    }

    public void setActionListener(OnMessageAction l) {
        actionListener = l;
    }

    public void setImageClickListener(OnImageClick l) {
        imageClick = l;
    }

    public void setImageBrowseListener(OnImageBrowse l) {
        imageBrowse = l;
    }

    public void setQuoteListener(OnQuoteClick l) {
        quoteListener = l;
    }

    public void setReactionListener(OnReactionToggle l) {
        reactionListener = l;
    }

    public void setCopyListener(OnCopy l) {
        copyListener = l;
    }

    public void setSelectionListener(OnSelectionChanged l) {
        selectionListener = l;
    }

    public void setFileBytesResolver(OnFileBytes l) {
        fileBytes = l;
    }

    public void setFileOpenListener(OnFileOpen l) {
        fileOpen = l;
    }

    public void setRetryListener(OnRetry l) {
        retryListener = l;
    }

    static {
        VoicePlayer.setListener((id, fraction, playing) -> {
            // 由绑定的 VH 直接更新；此处不做全局刷新
        });
    }

    private static final Pattern URL_PATTERN = Pattern.compile(
            "(https?://[\\w./?=&#%+,:;@!'()*\\[\\]-]+)|(www\\.[\\w./?=&#%+,:;@!'()*\\[\\]-]+)");

    private String fmtTime(long ts) {
        return new SimpleDateFormat("HH:mm", Locale.CHINA).format(new Date(ts));
    }

    private String humanSize(long n) {
        if (n < 1024) return n + " B";
        if (n < 1024 * 1024) return (n / 1024) + " KB";
        return String.format(Locale.CHINA, "%.1f MB", n / (1024.0 * 1024.0));
    }

    /** 已读成员数（排除本人 PIN，避免把自己算进「X人已读」）。 */
    private static int readOthers(Message m) {
        if (m.readBy == null || m.readBy.isEmpty()) return 0;
        String me = MbbmClient.get().getPin();
        int n = 0;
        for (String p : m.readBy) {
            if (p == null || p.isEmpty()) continue;
            if (me != null && me.equalsIgnoreCase(p)) continue;
            n++;
        }
        return n;
    }

    public void setData(List<Message> list) {
        setData(list, null);
    }

    public void setData(List<Message> list, String unreadId) {
        fullMessages = new ArrayList<>(list);
        unreadDividerId = unreadId;
        rebuild();
    }

    public void add(Message m) {
        if (m == null || m.id == null) return;
        // 去重：同 id 已存在则不重复添加（防止 SSE 重投 / 重连补拉产生重复气泡）
        if (MessageListLogic.containsId(fullMessages, m.id)) return;
        // 快路径：会话已就位 + 单调追加到末尾 + 非过滤态 + 无待定位的旧未读线
        //  => 直接增量插入（新消息 append 到底），避免整表 notifyDataSetChanged 导致列表闪跳/滚动不跟手。
        // v1.31.0：快路径判定统一走 MessageListLogic（纯 Java 可单测），生产与测试同一实现。
        Message tail = fullMessages.isEmpty() ? null : fullMessages.get(fullMessages.size() - 1);
        boolean bottomAppend = MessageListLogic.shouldBottomAppend(fullMessages, m, keyword, unreadDividerId);
        if (bottomAppend) {
            fullMessages.add(m);
            int insertPos = items.size();
            boolean sameDay = MessageListLogic.sameDay(tail.ts, m.ts);
            // 跨天需在末尾补时间头，保证 DATE 分隔正确
            if (!sameDay) {
                items.add("DATE:" + MessageListLogic.dayLabel(m.ts));
                insertPos = items.size();
            }
            boolean grouped = MessageListLogic.isGrouped(tail, m);
            items.add(new MsgItem(m, grouped));
            pendingAnim.add(m.id);
            // v1.31.0 修复：跨天实际向 items 插入了 2 项（DATE 头 + MsgItem），旧实现只
            // notifyItemInserted(insertPos) 单插通知，RecyclerView 记录数与 adapter 数据
            // 不一致，存在列表错位 / IndexOutOfBounds 崩溃风险。跨天改用 Range 通知
            // [insertPos-1, 2)；同天单插 1 项继续走 notifyItemInserted。
            if (!sameDay) {
                notifyItemRangeInserted(insertPos - 1, 2);
            } else {
                notifyItemInserted(insertPos);
            }
            return;
        }
        // 慢路径：乱序插入 / 过滤态 / 带未读线 → 整表重建
        int idx = 0;
        while (idx < fullMessages.size() && fullMessages.get(idx).ts <= m.ts) idx++;
        fullMessages.add(idx, m);
        unreadDividerId = null; // 实时新增消息不再展示旧的未读分隔线
        pendingAnim.add(m.id);
        rebuild();
    }

    /** 按 id 移除一条消息（如发送失败后清除临时气泡）。 */
    public void removeById(String id) {
        if (id == null) return;
        for (int i = 0; i < fullMessages.size(); i++) {
            if (id.equals(fullMessages.get(i).id)) {
                fullMessages.remove(i);
                break;
            }
        }
        rebuild();
    }

    /** 把 id=oldId 的气泡替换为 m（发送成功时把「发送中」的 tmp 替换为 real）。 */
    public void replaceById(String oldId, Message m) {
        if (oldId == null || m == null) return;
        // v1.46.0：WS 毫秒直推会让自身回显早于 HTTP 回调，real 可能已在列表中。
        // 此时只删 tmp 保留真实气泡，绝不 add 第二遍（双气泡）。
        if (com.mbbm.im.util.SendReliabilityLogic.alreadyHasReal(fullMessages, oldId, m)) {
            for (int i = 0; i < fullMessages.size(); i++) {
                if (oldId.equals(fullMessages.get(i).id)) {
                    fullMessages.remove(i);
                    break;
                }
            }
            rebuild();
            return;
        }
        for (int i = 0; i < fullMessages.size(); i++) {
            if (oldId.equals(fullMessages.get(i).id)) {
                fullMessages.set(i, m); // 保留位置，避免滚动跳动；add 的去重/排序对 tmp 不再生效
                pendingAnim.add(m.id);
                rebuild();
                return;
            }
        }
        add(m); // 没找到就当新增
    }

    /** v1.46.0：局部更新我方消息发送状态（FAILED ⇄ SENDING），不整表重建。 */
    public void markStatusLocal(String id, int status) {
        if (id == null) return;
        for (Message m : fullMessages) {
            if (id.equals(m.id)) {
                m.status = status;
                break;
            }
        }
        int pos = findPositionById(id);
        if (pos >= 0) notifyItemChanged(pos);
    }

    /** v1.46.0：按 id 取当前会话消息（失败重发用）。 */
    public Message findMessageById(String id) {
        if (id == null) return null;
        for (Message m : fullMessages) {
            if (id.equals(m.id)) return m;
        }
        return null;
    }

    public void updateReactions(String id, String json) {
        for (Message m : fullMessages) {
            if (m.id.equals(id)) {
                m.reactions = json;
                break;
            }
        }
        int pos = -1;
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i) instanceof MsgItem && ((MsgItem) items.get(i)).m.id.equals(id)) {
                pos = i;
                break;
            }
        }
        if (pos >= 0) notifyItemChanged(pos);
    }

    /** v1.30.0：本地把某条我方消息置为「已读」（对端回执已落 store），仅局部刷新单气泡，不再整表重建。 */
    public void markReadLocal(String id) {
        if (id == null) return;
        boolean changed = false;
        for (Message m : fullMessages) {
            if (id.equals(m.id) && m.status != Message.STATUS_READ) {
                m.status = Message.STATUS_READ;
                changed = true;
                break;
            }
        }
        if (!changed) return;
        int pos = -1;
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i) instanceof MsgItem && ((MsgItem) items.get(i)).m.id.equals(id)) {
                pos = i;
                break;
            }
        }
        if (pos >= 0) notifyItemChanged(pos);
    }

    /** v1.30.0：本地把某条消息置为已撤回（SSE 撤回已落 store），局部刷新为灰条。 */
    public void markRecalledLocal(String id) {
        if (id == null) return;
        boolean changed = false;
        for (Message m : fullMessages) {
            if (id.equals(m.id) && !m.recalled) {
                m.recalled = true;
                changed = true;
                break;
            }
        }
        if (!changed) return;
        int pos = -1;
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i) instanceof MsgItem && ((MsgItem) items.get(i)).m.id.equals(id)) {
                pos = i;
                break;
            }
        }
        if (pos >= 0) notifyItemChanged(pos);
    }

    public int findPositionById(String id) {
        for (int i = 0; i < items.size(); i++) {
            if (items.get(i) instanceof MsgItem && ((MsgItem) items.get(i)).m.id.equals(id)) return i;
        }
        return -1;
    }

    public int getUnreadDividerPos() {
        return unreadDividerPos;
    }

    /** 按关键字过滤当前会话消息（图片按文件名匹配）；keyword 为空恢复全量。 */
    public void filter(String kw) {
        keyword = kw == null ? "" : kw.trim();
        rebuild();
    }

    public void clearFilter() {
        keyword = "";
        rebuild();
    }

    private void rebuild() {
        items.clear();
        unreadDividerPos = -1;
        String lastDay = "";
        Message prev = null;
        boolean unreadInserted = false;
        for (Message m : fullMessages) {
            if (!keyword.isEmpty()) {
                String hay = "file".equals(m.kind) || "voice".equals(m.kind)
                        ? (m.fileName != null ? m.fileName : "")
                        : (m.text != null ? m.text : "");
                if (hay == null || !hay.toLowerCase().contains(keyword.toLowerCase())) continue;
            }
            String d = MessageListLogic.dayKey(m.ts);
            boolean newDay = !d.equals(lastDay);
            if (newDay) {
                items.add("DATE:" + MessageListLogic.dayLabel(m.ts));
                lastDay = d;
                prev = null;
            }
            // 未读分隔线（首条未读消息之前插入一次）
            if (unreadDividerId != null && !unreadInserted && m.id != null && m.id.equals(unreadDividerId)) {
                items.add("UNREAD:以下为新消息");
                unreadInserted = true;
                unreadDividerPos = items.size() - 1;
            }
            boolean grouped = prev != null && MessageListLogic.isGrouped(prev, m);
            items.add(new MsgItem(m, grouped));
            prev = m;
        }
        notifyDataSetChanged();
    }

    @NonNull
    @Override
    public RecyclerView.ViewHolder onCreateViewHolder(@NonNull ViewGroup p, int vt) {
        if (vt == VT_DATE) {
            View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_date, p, false);
            return new DateVH(v);
        }
        View v = LayoutInflater.from(p.getContext()).inflate(R.layout.item_message, p, false);
        return new VH(v);
    }

    @Override
    public void onBindViewHolder(@NonNull RecyclerView.ViewHolder h, int i) {
        if (h instanceof DateVH) {
            String s = (String) items.get(i);
            DateVH dvh = (DateVH) h;
            if (s.startsWith("UNREAD:")) {
                dvh.tv.setText("— 以下为新消息 —");
                dvh.tv.setTextColor(ThemeColors.danger(dvh.itemView.getContext()));
                dvh.tv.setBackgroundResource(R.drawable.bg_unread_divider);
            } else {
                dvh.tv.setText(s.substring("DATE:".length()));
                dvh.tv.setTextColor(ThemeColors.dim(dvh.itemView.getContext()));
                dvh.tv.setBackgroundResource(R.drawable.bg_date_pill);
            }
            return;
        }
        VH vh = (VH) h;
        MsgItem mi = (MsgItem) items.get(i);
        Message m = mi.m;
        vh.msg = m;

        if (m.recalled) {
            vh.row.setVisibility(View.GONE);
            vh.recalled.setVisibility(View.VISIBLE);
            vh.recalled.setText(m.mine ? "你撤回了一条消息" : "对方撤回了一条消息");
            vh.itemView.setAlpha(1f);
            return;
        }
        vh.row.setVisibility(View.VISIBLE);
        vh.recalled.setVisibility(View.GONE);

        boolean mine = m.mine;
        String clientPin = MbbmClient.get().getPin();
        String token = MbbmClient.get().getToken();

        // 群@我 高亮（atList 含本人 PIN 且非自己发送时显示「有人@我」）
        boolean atMe = !mine && m.atList != null && !m.atList.isEmpty()
                && clientPin != null && m.atList.contains(clientPin.toUpperCase());
        vh.tvAtme.setVisibility(atMe ? View.VISIBLE : View.GONE);

        // 行对齐 + 头像（合并时对方头像隐藏但保留占位，保持气泡左对齐）
        vh.row.setGravity(mine ? Gravity.END : Gravity.START);
        // v1.51.0：content 是包住气泡/引用/转发/表情/时间的竖排容器，必须整体跟随方向。
        // 旧代码只调 metaRow.setGravity()——那设置的是 metaRow 内部子元素的对齐，
        // 对 metaRow 自身在 content 中的位置无效，导致我方消息气泡靠右、时间/引用/表情却靠左。
        vh.content.setGravity(mine ? Gravity.END : Gravity.START);
        // 群发送者名（仅每组首条；被@时变红）
        boolean isGroup = m.groupId != null && !m.groupId.isEmpty();
        String senderFallback = (!m.senderName.isEmpty()) ? m.senderName
                : (m.from != null && !m.from.isEmpty() ? m.from : "?");
        if (!mine && isGroup && !mi.grouped) {
            vh.tvSender.setVisibility(View.VISIBLE);
            vh.tvSender.setText(senderFallback);
            vh.tvSender.setTextColor(atMe ? ThemeColors.danger(vh.itemView.getContext()) : ThemeColors.dim(vh.itemView.getContext()));
        } else {
            vh.tvSender.setVisibility(View.GONE);
        }
        if (mine) {
            vh.avatar.setVisibility(View.GONE);
        } else {
            vh.avatar.setVisibility(mi.grouped ? View.INVISIBLE : View.VISIBLE);
            if (!mi.grouped) {
                // v1.14.0：AvatarLoader 异步拉取远程头像（带 LruCache），失败时回退色块
                AvatarLoader.load(vh.avatar, token, m.from, senderFallback);
            }
        }

        // 气泡容器水平对齐
        LinearLayout.LayoutParams blp = (LinearLayout.LayoutParams) vh.bubbleWrap.getLayoutParams();
        blp.gravity = mine ? Gravity.END : Gravity.START;
        vh.bubbleWrap.setLayoutParams(blp);

        // 尾巴（仅每组首条显示）
        RelativeLayout.LayoutParams tlp = (RelativeLayout.LayoutParams) vh.tail.getLayoutParams();
        tlp.addRule(RelativeLayout.ALIGN_PARENT_START, mine ? 0 : RelativeLayout.TRUE);
        tlp.addRule(RelativeLayout.ALIGN_PARENT_END, mine ? RelativeLayout.TRUE : 0);
        vh.tail.setLayoutParams(tlp);
        // v1.51.0：我方尾巴改用品牌令牌，与气泡渐变底色 accent_red 同色并随深浅主题走；
        // 旧硬编码 0xFFE53935 是偏橙红，贴在 #C8102E 气泡上有明显色差。
        vh.tail.setColorFilter(mine ? ThemeColors.brand(vh.itemView.getContext()) : 0xFF1A1D24,
                PorterDuff.Mode.SRC_IN);
        vh.tail.setVisibility(mi.grouped ? View.GONE : View.VISIBLE);

        // meta 行对齐
        vh.metaRow.setGravity(mine ? Gravity.END : Gravity.START);

        // 引用回复块
        if (m.replyToId != null && !m.replyToId.isEmpty()) {
            vh.quoteLayout.setVisibility(View.VISIBLE);
            vh.quoteSender.setText(m.replyToSender != null && !m.replyToSender.isEmpty() ? m.replyToSender : "引用");
            String q = m.replyToText != null ? m.replyToText : "";
            if (q.isEmpty()) q = "[消息]";
            vh.quoteText.setText(q);
            final String rid = m.replyToId;
            vh.quoteLayout.setOnClickListener(v -> {
                if (quoteListener != null) quoteListener.onQuoteClick(rid);
            });
        } else {
            vh.quoteLayout.setVisibility(View.GONE);
        }

        // 文本 / 图片 / 语音 / 文件
        vh.bubble.setVisibility(View.GONE);
        vh.bubble.setOnClickListener(null); // v1.41.0：防 VH 复用把上一条文件的点击带到文本消息
        vh.imgFile.setVisibility(View.GONE);
        vh.voiceLayout.setVisibility(View.GONE);

        boolean hasLink = false;
        if ("voice".equals(m.kind)) {
            vh.voiceLayout.setVisibility(View.VISIBLE);
            vh.voiceLayout.setBackgroundResource(mine ? R.drawable.bg_bubble_me : R.drawable.bg_bubble_other);
            vh.voiceDur.setText((m.voiceDur > 0 ? m.voiceDur : 1) + "″");
            bindVoice(vh, m);
        } else if ("file".equals(m.kind)) {
            String display = m.fileName + (m.fileSize > 0 ? "  (" + humanSize(m.fileSize) + ")" : "");
            if (m.mime.startsWith("image/") && !m.fileUrl.isEmpty()) {
                vh.imgFile.setVisibility(View.VISIBLE);
                vh.bubble.setText(highlight(display));
                vh.bubble.setVisibility(View.VISIBLE);
                vh.bubble.setBackgroundResource(mine ? R.drawable.bg_bubble_me : R.drawable.bg_bubble_other);
                vh.bubble.setTextColor(mine ? 0xFFFFFFFF : 0xFFE8EAED);
                final String url = m.fileUrl;
                if (m.encFile && fileBytes != null) {
                    // v1.39.0：E2EE 文件——下载密文→会话密钥解密→内存解码，零明文落盘。
                    ImageLoader.get().loadBytes(vh.imgFile.getContext(), vh.imgFile, m.id,
                            () -> fileBytes.load(m), 720, 540);
                } else {
                    loadImage(vh.imgFile, m.fileUrl);
                }
                vh.imgFile.setOnClickListener(v -> {
                    // v1.41.0：E2EE 图片可左右翻看同会话其它 E2EE 图（逐张按 id 解密）；
                    // 没有批量监听或普通图仍走原单图 URL 路径。
                    if (m.encFile && imageBrowse != null) {
                        String[] ids = encImageIds(m);
                        if (ids.length > 0) {
                            int at = 0;
                            for (int k = 0; k < ids.length; k++) {
                                if (ids[k].equals(m.id)) { at = k; break; }
                            }
                            imageBrowse.onImageBrowse(url, ids, at);
                            return;
                        }
                    }
                    if (imageClick != null) {
                        // E2EE 图片传特殊 scheme，ChatActivity.openViewer 识别后走字节模式
                        imageClick.onImageClick(m.encFile ? ("mbbm-enc://" + m.id) : url);
                    }
                });
            } else {
                vh.bubble.setVisibility(View.VISIBLE);
                vh.bubble.setText(highlight(display));
                vh.bubble.setBackgroundResource(mine ? R.drawable.bg_bubble_me : R.drawable.bg_bubble_other);
                vh.bubble.setTextColor(mine ? 0xFFFFFFFF : 0xFFE8EAED);
                // v1.41.0：一般文件也可点击打开（此前纯文本气泡点不动）
                vh.bubble.setOnClickListener(v -> {
                    if (fileOpen != null) fileOpen.onFileOpen(m);
                });
            }
        } else {
            vh.bubble.setVisibility(View.VISIBLE);
            vh.bubble.setText(highlight(m.text));
            vh.bubble.setBackgroundResource(mine ? R.drawable.bg_bubble_me : R.drawable.bg_bubble_other);
            vh.bubble.setTextColor(mine ? 0xFFFFFFFF : 0xFFE8EAED);
            hasLink = URL_PATTERN.matcher(m.text == null ? "" : m.text).find();
        }

        // 表情回应
        bindReactions(vh, m);

        // 时间 + 加密锁 + 状态 + 转发/编辑标记
        vh.time.setText(fmtTime(m.ts));
        vh.lock.setVisibility(m.enc ? View.VISIBLE : View.GONE);
        vh.tvEdited.setVisibility(m.edited ? View.VISIBLE : View.GONE);
        if (m.forwarded) {
            vh.tvForward.setVisibility(View.VISIBLE);
            String from = (m.forwardFrom != null && !m.forwardFrom.isEmpty()) ? m.forwardFrom : "聊天";
            vh.tvForward.setText("↪ 转发自 " + from);
        } else {
            vh.tvForward.setVisibility(View.GONE);
        }
        if (mine) {
            vh.status.setVisibility(View.VISIBLE);
            // 群聊我方消息：展示已读人数（排除自己），无已读则回退送达/发送中态
            if (isGroup && m.readBy != null && readOthers(m) > 0) {
                vh.status.setText("👁 " + readOthers(m) + "人已读");
                vh.status.setTextColor(ThemeColors.danger(vh.itemView.getContext()));
            } else if (m.status == Message.STATUS_READ) {
                vh.status.setText("✓✓");
                vh.status.setTextColor(ThemeColors.danger(vh.itemView.getContext()));
            } else if (m.status == Message.STATUS_DELIVERED) {
                vh.status.setText("✓");
                vh.status.setTextColor(ThemeColors.muted(vh.itemView.getContext()));
            } else if (m.status == Message.STATUS_FAILED) {
                vh.status.setText("发送失败 · 点击重发");
                vh.status.setTextColor(ThemeColors.danger(vh.itemView.getContext()));
            } else {
                vh.status.setText("⌛");
                vh.status.setTextColor(ThemeColors.muted(vh.itemView.getContext()));
            }
            // v1.46.0：失败气泡点击重发；VH 复用时必须先清旧监听，防点到上一条消息。
            vh.status.setOnClickListener(m.status == Message.STATUS_FAILED && retryListener != null
                    ? v -> retryListener.onRetry(m.id) : null);
        } else {
            vh.status.setVisibility(View.GONE);
            vh.status.setOnClickListener(null);
        }

        // ---- 多选态 UI ----
        if (selectMode) {
            vh.selCheck.setVisibility(View.VISIBLE);
            vh.selCheck.setImageResource(isSelected(m.id) ? R.drawable.bg_sel_on : R.drawable.bg_sel_off);
            vh.itemView.setAlpha(isSelected(m.id) ? 1f : 0.5f);
        } else {
            vh.selCheck.setVisibility(View.GONE);
            vh.itemView.setAlpha(1f);
        }

        // 搜索跳转高亮（v1.15.0）：命中消息整行染红
        if (highlightId != null && m.id != null && highlightId.equals(m.id)) {
            vh.itemView.setBackgroundColor(0x33E53935);
        } else {
            vh.itemView.setBackgroundColor(0x00000000);
        }

        // ---- 单击（选择态切换选中）/ 长按（菜单）----
        vh.row.setOnClickListener(v -> {
            if (selectMode) toggleSelect(m.id);
        });
        vh.row.setOnLongClickListener(v -> {
            if (actionListener != null) actionListener.onLongClick(m, vh.row);
            return true;
        });

        // ---- 双击气泡复制（仅非链接、非选择态）----
        if (!selectMode && !hasLink) {
            vh.bubble.setOnTouchListener((v, ev) -> {
                vh.gd.onTouchEvent(ev);
                return false;
            });
        } else {
            vh.bubble.setOnTouchListener(null);
        }

        // 进入动画（仅新追加的消息）
        if (pendingAnim.contains(m.id)) {
            pendingAnim.remove(m.id);
            vh.itemView.setAlpha(selectMode ? (isSelected(m.id) ? 1f : 0.5f) : 1f);
            vh.itemView.setTranslationY(12f);
            int delay = (i < 0 ? 0 : Math.min(i, 12)) * 18;
            vh.itemView.animate().alpha(selectMode ? (isSelected(m.id) ? 1f : 0.5f) : 1f)
                    .translationY(0f).setDuration(180).setStartDelay(delay).start();
        }

        boundVH.put(m.id, vh);
    }

    @Override
    public void onViewRecycled(@NonNull RecyclerView.ViewHolder h) {
        super.onViewRecycled(h);
        if (h instanceof VH) {
            boundVH.values().remove(h);
        }
    }

    /** 当前会话内所有 E2EE 图片消息 id（多图翻页用；顺序与会话消息顺序一致）。 */
    private String[] encImageIds(Message current) {
        List<String> out = new ArrayList<>();
        for (Object o : fullMessages) {
            if (!(o instanceof Message)) continue;
            Message x = (Message) o;
            if ("file".equals(x.kind) && x.encFile && x.mime != null && x.mime.startsWith("image/")
                    && x.fileUrl != null && !x.fileUrl.isEmpty() && x.id != null) out.add(x.id);
        }
        if (!out.isEmpty() && !out.contains(current.id)) out.add(current.id); // 搜索过滤态容错
        return out.toArray(new String[0]);
    }

    private void bindVoice(VH vh, Message m) {
        final String id = m.id;
        boolean playing = id.equals(VoicePlayer.current());
        vh.btnVoicePlay.setText(playing ? "⏸" : "▶");
        vh.voiceProgress.setProgress(0);
        // 微信式：气泡宽度随时长成比例（短语音短条、长语音长条；长语音增长趋缓），封顶 240dp
        final float d = vh.itemView.getResources().getDisplayMetrics().density;
        int durSec = m.voiceDur > 0 ? m.voiceDur : 1;
        float perSec = durSec <= 10 ? 3.2f : (durSec <= 30 ? 1.8f : 1.0f);
        float widthDp = 96f + Math.min(durSec, 60) * perSec;
        widthDp = Math.max(96f, Math.min(widthDp, 240f));
        ViewGroup.LayoutParams vlp = vh.voiceLayout.getLayoutParams();
        vlp.width = Math.round(widthDp * d);
        vh.voiceLayout.setLayoutParams(vlp);
        // 播放态气泡轻微提亮提示
        vh.voiceLayout.setAlpha(playing ? 0.9f : 1f);
        vh.btnVoicePlay.setOnClickListener(v -> {
            String path = (m.localPath != null && !m.localPath.isEmpty()) ? m.localPath : "";
            String url = m.fileUrl != null ? m.fileUrl : "";
            // v1.40.0：接收端 E2EE 语音没有本地明文副本——后台下载密文→会话密钥解密→
            // 内存字节交给 MediaPlayer（零明文落盘）。本机自己发的语音仍走 localPath 明文快路径。
            if (m.encFile && fileBytes != null && path.isEmpty()) {
                final long gen = voiceSeq.incrementAndGet();
                final Message src = m;
                // v1.41.0：解密/下载在后台，先给可见反馈，避免点了像没反应
                vh.btnVoicePlay.setText("…");
                vh.voiceLayout.setAlpha(0.6f);
                VOICE_IO.execute(() -> {
                    try {
                        final byte[] plain = fileBytes.load(src);
                        vh.itemView.post(() -> {
                            if (voiceSeq.get() == gen) VoicePlayer.toggleBytes(vh.itemView.getContext(), id, plain);
                        });
                    } catch (Exception e) {
                        vh.itemView.post(() -> {
                            if (voiceSeq.get() == gen) {
                                VoicePlayer.release();
                                updateVoiceProgress(id, 0, false);
                                Toast.makeText(vh.itemView.getContext(), "语音解密失败，请检查网络或会话密钥",
                                        Toast.LENGTH_SHORT).show();
                            }
                        });
                    }
                });
                return;
            }
            if (url.isEmpty() && path.isEmpty()) return;
            VoicePlayer.toggle(vh.itemView.getContext(), id, path, url);
        });
        vh._id = id;
    }

    /** 由外部（VoicePlayer 回调）调用，更新对应消息的播放进度。 */
    public void updateVoiceProgress(String id, int fraction, boolean playing) {
        VH vh = boundVH.get(id);
        if (vh != null) {
            vh.voiceProgress.setProgress(fraction);
            vh.btnVoicePlay.setText(playing ? "⏸" : "▶");
        }
    }

    private void bindReactions(VH vh, Message m) {
        vh.reactions.removeAllViews();
        if (m.reactions == null || m.reactions.isEmpty()) {
            vh.reactions.setVisibility(View.GONE);
            return;
        }
        try {
            JSONObject jo = new JSONObject(m.reactions);
            Iterator<String> it = jo.keys();
            while (it.hasNext()) {
                String em = it.next();
                int cnt = jo.optInt(em, 0);
                if (cnt <= 0) continue;
                TextView chip = new TextView(vh.itemView.getContext());
                chip.setText(em + " " + cnt);
                chip.setTextSize(12);
                chip.setTextColor(ThemeColors.text(vh.itemView.getContext()));
                chip.setBackgroundResource(R.drawable.bg_chip);
                chip.setPadding(10, 4, 10, 4);
                LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                clp.setMargins(0, 0, 6, 0);
                chip.setLayoutParams(clp);
                final String emoji = em;
                chip.setOnClickListener(v -> {
                    if (reactionListener != null) reactionListener.onReactionToggle(m, emoji);
                });
                vh.reactions.addView(chip);
            }
            vh.reactions.setVisibility(vh.reactions.getChildCount() > 0 ? View.VISIBLE : View.GONE);
        } catch (Exception e) {
            vh.reactions.setVisibility(View.GONE);
        }
    }

    private CharSequence highlight(String text) {
        if (text == null) return "";
        if (keyword.isEmpty()) return text;
        String t = text.toLowerCase();
        String k = keyword.toLowerCase();
        if (!t.contains(k)) return text;
        SpannableString ss = new SpannableString(text);
        int idx = 0;
        while ((idx = t.indexOf(k, idx)) >= 0) {
            ss.setSpan(new ForegroundColorSpan(0xFFE53935), idx, idx + k.length(), SpannableString.SPAN_EXCLUSIVE_EXCLUSIVE);
            idx += k.length();
        }
        return ss;
    }

    @Override
    public int getItemViewType(int i) {
        Object o = items.get(i);
        if (o instanceof String) {
            String s = (String) o;
            if (s.startsWith("DATE:") || s.startsWith("UNREAD:")) return VT_DATE;
        }
        return VT_MSG;
    }

    @Override
    public int getItemCount() {
        return items.size();
    }

    public int matchCount() {
        int n = 0;
        for (Object o : items) if (o instanceof MsgItem) n++;
        return n;
    }

    /** v1.15.0：设置/清除搜索跳转高亮目标消息 id。 */
    public void setHighlight(String id) {
        highlightId = id;
        notifyDataSetChanged();
    }

    /** 查找指定消息 id 在当前列表中的位置（用于跳转滚动）。 */
    public int findPosition(String id) {
        if (id == null) return -1;
        for (int i = 0; i < items.size(); i++) {
            Object o = items.get(i);
            if (o instanceof MsgItem) {
                Message m = ((MsgItem) o).m;
                if (m.id != null && m.id.equals(id)) return i;
            }
        }
        return -1;
    }

    // ---------------- 多选态 API ----------------

    public boolean isSelectMode() {
        return selectMode;
    }

    public void enterSelectMode() {
        selectMode = true;
        selected.clear();
        notifyDataSetChanged();
    }

    public void exitSelectMode() {
        selectMode = false;
        selected.clear();
        notifyDataSetChanged();
    }

    public void toggleSelect(String id) {
        if (id == null) return;
        if (selected.contains(id)) selected.remove(id);
        else selected.add(id);
        int p = findPositionById(id);
        if (p >= 0) notifyItemChanged(p);
        if (selectionListener != null) selectionListener.onSelectionChanged(selected.size());
    }

    public boolean isSelected(String id) {
        return selected.contains(id);
    }

    public int selectedCount() {
        return selected.size();
    }

    public List<Message> getSelectedMessages() {
        List<Message> r = new ArrayList<>();
        for (Message m : fullMessages) if (selected.contains(m.id)) r.add(m);
        return r;
    }

    /** v1.30.0：统一走 ImageLoader（内存+磁盘缓存+按需降采样），替换旧裸 HttpURLConnection 全尺寸解码。 */
    private void loadImage(ImageView iv, String url) {
        ImageLoader.get().load(iv.getContext(), iv, url, 720, 540);
    }

    class VH extends RecyclerView.ViewHolder {
        LinearLayout row;
        ImageView avatar;
        LinearLayout content;
        RelativeLayout bubbleWrap;
        LinearLayout quoteLayout;
        TextView quoteSender;
        TextView quoteText;
        TextView bubble;
        ImageView imgFile;
        LinearLayout voiceLayout;
        TextView btnVoicePlay;
        ProgressBar voiceProgress;
        TextView voiceDur;
        LinearLayout reactions;
        LinearLayout metaRow;
        TextView time;
        TextView lock;
        TextView status;
        TextView recalled;
        TextView tvAtme;
        TextView tvSender;
        TextView tvForward;
        TextView tvEdited;
        ImageView tail;
        ImageView selCheck;
        String _id;
        Message msg;
        GestureDetector gd;

        VH(View v) {
            super(v);
            row = v.findViewById(R.id.row);
            avatar = v.findViewById(R.id.img_avatar);
            content = v.findViewById(R.id.content);
            bubbleWrap = v.findViewById(R.id.bubble_wrap);
            quoteLayout = v.findViewById(R.id.quote_layout);
            quoteSender = v.findViewById(R.id.tv_quote_sender);
            quoteText = v.findViewById(R.id.tv_quote_text);
            bubble = v.findViewById(R.id.tv_bubble);
            imgFile = v.findViewById(R.id.img_file);
            voiceLayout = v.findViewById(R.id.voice_layout);
            btnVoicePlay = v.findViewById(R.id.btn_voice_play);
            voiceProgress = v.findViewById(R.id.voice_progress);
            voiceDur = v.findViewById(R.id.tv_voice_dur);
            reactions = v.findViewById(R.id.reactions);
            metaRow = v.findViewById(R.id.meta_row);
            time = v.findViewById(R.id.tv_time);
            lock = v.findViewById(R.id.tv_lock);
            status = v.findViewById(R.id.tv_status);
            recalled = v.findViewById(R.id.tv_recalled);
            tvAtme = v.findViewById(R.id.tv_atme);
            tvSender = v.findViewById(R.id.tv_sender);
            tvForward = v.findViewById(R.id.tv_forward);
            tvEdited = v.findViewById(R.id.tv_edited);
            tail = v.findViewById(R.id.tail);
            selCheck = v.findViewById(R.id.sel_check);
            gd = new GestureDetector(v.getContext(), new GestureDetector.SimpleOnGestureListener() {
                @Override
                public boolean onDown(MotionEvent e) {
                    return true;
                }

                @Override
                public boolean onDoubleTap(MotionEvent e) {
                    if (copyListener != null && msg != null) copyListener.onCopy(msg);
                    return true;
                }
            });
        }
    }

    static class DateVH extends RecyclerView.ViewHolder {
        TextView tv;

        DateVH(View v) {
            super(v);
            tv = v.findViewById(R.id.tv_date);
        }
    }
}
