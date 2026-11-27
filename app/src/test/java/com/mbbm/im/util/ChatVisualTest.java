package com.mbbm.im.util;

import org.junit.Test;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

import static org.junit.Assert.*;

/**
 * v1.51.0 聊天主场景视觉精修判据。
 *
 * 针对真实发现的对齐 bug：我方消息气泡靠右，但 content 容器内的
 * 引用/转发/表情/时间行仍靠左（旧代码只调 metaRow.setGravity，
 * 那设置的是 metaRow 内部子元素，对 metaRow 自身在父容器位置无效）。
 *
 * 每条断言都定位到具体文件 + 具体属性，防止「类里出现过 setGravity 就算修了」的假绿。
 */
public class ChatVisualTest {

    private static final String JAVA = "com/mbbm/im/adapter/MessageAdapter.java";

    /** V1：content 容器必须整体跟随消息方向对齐（核心修复）。 */
    @Test
    public void V1_contentGravityFollowsMine() {
        String src = readJava(JAVA);
        assertFalse("MessageAdapter 缺文件（判据空跑）", src.isEmpty());
        String target = "vh.content.setGravity(mine ? Gravity.END : Gravity.START)";
        assertTrue("content 容器必须按 mine 整体 END/START 对齐，否则引用/转发/表情/时间仍左对齐",
                src.contains(target));
    }

    /** V2：不得只靠 metaRow 内部 gravity 冒充对齐修复。 */
    @Test
    public void V2_notOnlyMetaRowGravity() {
        String src = readJava(JAVA);
        // 旧的错误写法仍在，但必须同时有 content 级对齐；只有 metaRow 而无 content 视为未修
        boolean hasContent = src.contains("vh.content.setGravity(mine ? Gravity.END : Gravity.START)");
        boolean hasMetaOnly = src.contains("vh.metaRow.setGravity(mine ? Gravity.END : Gravity.START)");
        assertTrue("存在 metaRow.setGravity 但缺 content.setGravity = 假修", hasContent || !hasMetaOnly);
    }

    /** V3：我方气泡尾巴走品牌令牌，与气泡同色且随主题，不得硬编码橙红。 */
    @Test
    public void V3_tailUsesBrandToken() {
        String src = readJava(JAVA);
        assertTrue("我方尾巴须用 ThemeColors.brand 令牌",
                src.contains("ThemeColors.brand(vh.itemView.getContext())"));
        assertFalse("我方尾巴不得再硬编码 0xFFE53935（与 #C8102E 气泡色差明显）",
                src.contains("mine ? 0xFFE53935"));
    }

    /** V4：消息行头像与标题栏头像尺寸一致（36dp），避免同一个人两处大小不同。 */
    @Test
    public void V4_avatarSizeConsistent() {
        String item = readRes("layout/item_message.xml");
        String chat = readRes("layout/activity_chat.xml");
        assertFalse("item_message.xml 缺文件（判据空跑）", item.isEmpty());
        assertFalse("activity_chat.xml 缺文件（判据空跑）", chat.isEmpty());
        assertTrue("消息行头像须 36dp 与标题栏一致",
                item.contains("android:id=\"@+id/img_avatar\" android:layout_width=\"36dp\" android:layout_height=\"36dp\""));
        assertTrue("标题栏头像须 36dp",
                chat.contains("android:id=\"@+id/img_avatar\" android:layout_width=\"36dp\" android:layout_height=\"36dp\""));
    }

    /** V5：消息区与底部操作区之间须有主题化分隔线（border_soft，非硬编码色）。 */
    @Test
    public void V5_bottomDividerThemed() {
        String chat = readRes("layout/activity_chat.xml");
        assertFalse("activity_chat.xml 缺文件（判据空跑）", chat.isEmpty());
        String divider = tagOf(chat, "divider_input");
        assertFalse("缺 divider_input 分隔线（判据空跑）", divider.isEmpty());
        assertTrue("底部分隔线须用 border_soft 令牌，而非硬编码色",
                divider.contains("android:background=\"@color/border_soft\""));
        assertFalse("底部分隔线不得硬编码颜色",
                divider.contains("android:background=\"#"));
    }

    /** V6：分隔线用的 border_soft 必须在深浅两套主题都有定义（浅色下不能消失）。 */
    @Test
    public void V6_dividerTokenInBothThemes() {
        String dark = readRes("values/colors.xml");
        String light = readRes("values-notnight/colors.xml");
        assertTrue("深色须定义 border_soft", dark.contains("<color name=\"border_soft\">"));
        assertTrue("浅色须定义 border_soft", light.contains("<color name=\"border_soft\">"));
    }

    /** 取包含指定 id 的标签片段（自闭合标签到 />）。 */
    private static String tagOf(String xml, String id) {
        String key = "@+id/" + id;
        int i = xml.indexOf(key);
        if (i < 0) return "";
        int start = xml.lastIndexOf('<', i);
        int end = xml.indexOf("/>", i);
        if (start < 0 || end < 0) return "";
        return xml.substring(start, end + 2);
    }

    private static String readJava(String rel) {
        File f = new File("src/main/java/" + rel);
        return f.isFile() ? text(f) : read("app/src/main/java/" + rel);
    }

    private static String readRes(String rel) {
        String[] roots = {"app/src/main/res/", "src/main/res/", ""};
        for (String root : roots) {
            File f = new File(root + rel);
            if (f.isFile()) return text(f);
        }
        return "";
    }

    private static String read(String rel) {
        File f = new File(rel);
        return f.isFile() ? text(f) : "";
    }

    private static String text(File f) {
        try {
            return new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        } catch (Exception e) {
            return "";
        }
    }
}
