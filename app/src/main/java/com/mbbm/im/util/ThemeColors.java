package com.mbbm.im.util;

import android.content.Context;

import androidx.core.content.ContextCompat;

import com.mbbm.im.R;

/**
 * v1.50.0：所有动态设置的颜色统一从主题令牌解析，禁止在 Java 里写死浅色字/深色底。
 * 资源在 values（深色）与 values-notnight（浅色）两套中同名存在，随主题自动切换。
 */
public final class ThemeColors {
    private ThemeColors() {
    }

    public static int text(Context c) {
        return ContextCompat.getColor(c, R.color.text_primary);
    }

    public static int dim(Context c) {
        return ContextCompat.getColor(c, R.color.text_dim);
    }

    public static int muted(Context c) {
        return ContextCompat.getColor(c, R.color.text_faint);
    }

    public static int danger(Context c) {
        return ContextCompat.getColor(c, R.color.danger);
    }

    public static int link(Context c) {
        return ContextCompat.getColor(c, R.color.link);
    }

    public static int brand(Context c) {
        return ContextCompat.getColor(c, R.color.accent_red);
    }

    /** 品牌红底按钮上的文字恒为白色，不随主题反转。 */
    public static int onPrimary(Context c) {
        return ContextCompat.getColor(c, R.color.on_primary);
    }

    public static int bar(Context c) {
        return ContextCompat.getColor(c, R.color.bg_dark);
    }

    public static int surfaceAlt(Context c) {
        return ContextCompat.getColor(c, R.color.channel_header_bg);
    }
}
