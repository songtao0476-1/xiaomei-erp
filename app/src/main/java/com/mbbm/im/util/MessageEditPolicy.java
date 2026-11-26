package com.mbbm.im.util;

/**
 * v1.38.0 消息编辑入口策略（与后端 /api/message/edit「仅发送者可编辑」修复对齐）。
 * 长按菜单「编辑」仅对本人消息且非文件/语音开放，防止任意参与者篡改他人已发消息。
 * 纯静态逻辑便于单测固化。
 */
public final class MessageEditPolicy {

    private MessageEditPolicy() {
    }

    /** 是否展示「编辑」菜单项：仅本人 + 非文件/语音（文件与语音不支持改写文本；null 视为文本）。 */
    public static boolean canShowEdit(boolean mine, String kind) {
        if (!mine) return false;
        return !"file".equals(kind) && !"voice".equals(kind);
    }

    /** 是否允许发起编辑请求（对齐服务端：仅发送者可编辑，其余身份一律拒绝）。 */
    public static boolean canEdit(boolean mine, boolean isRecipient, boolean isGroupMember) {
        return mine;
    }
}
