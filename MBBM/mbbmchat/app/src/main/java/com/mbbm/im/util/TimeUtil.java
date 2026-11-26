package com.mbbm.im.util;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

public final class TimeUtil {
    private TimeUtil() {
    }

    public static String format(long ts) {
        if (ts <= 0) return "";
        SimpleDateFormat sdf = new SimpleDateFormat("HH:mm", Locale.CHINA);
        return sdf.format(new Date(ts));
    }
}
