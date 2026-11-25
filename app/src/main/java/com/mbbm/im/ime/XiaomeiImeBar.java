package com.mbbm.im.ime;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.View;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.TextView;

import com.mbbm.im.R;

import java.util.List;

/**
 * 小莓输入法候选条（安卓端 UI）
 * 在聊天输入框上方渲染小莓大脑候选；来源徽标：莓=小莓大脑AI，云=云词同步，无标=本地/用户词频。
 */
public class XiaomeiImeBar extends HorizontalScrollView {
    private final LinearLayout row;
    private OnCandPick listener;

    public interface OnCandPick { void onPick(String word, String source); }

    public XiaomeiImeBar(Context context) {
        super(context);
        setHorizontalScrollBarEnabled(false);
        row = new LinearLayout(context);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(8, 6, 8, 6);
        addView(row);
        setVisibility(View.GONE);
    }

    public void setOnCandPick(OnCandPick l) { this.listener = l; }

    public void showCands(List<XiaomeiImeEngine.Cand> cands) {
        row.removeAllViews();
        if (cands == null || cands.isEmpty()) {
            setVisibility(View.GONE);
            return;
        }
        Context c = getContext();
        int max = Math.min(cands.size(), 12);
        for (int i = 0; i < max; i++) {
            final XiaomeiImeEngine.Cand cand = cands.get(i);
            TextView chip = new TextView(c);
            String tag = "";
            int tagColor = Color.parseColor("#888888");
            if ("ai".equals(cand.source)) { tag = "🍓"; tagColor = Color.parseColor("#E0314B"); }
            else if ("cloud".equals(cand.source)) { tag = "云"; tagColor = Color.parseColor("#3A7AFE"); }
            else if ("user".equals(cand.source)) { tag = "我"; tagColor = Color.parseColor("#2BB673"); }
            String label = (i < 9 ? (i + 1) + "." : "") + cand.word + (tag.isEmpty() ? "" : tag);
            chip.setText(label);
            chip.setTextSize(15);
            chip.setTypeface(null, Typeface.BOLD);
            chip.setTextColor(Color.parseColor("#FFFFFF"));
            chip.setPadding(18, 10, 18, 10);
            chip.setBackgroundResource(R.drawable.bg_chip);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            lp.setMargins(4, 0, 4, 0);
            chip.setLayoutParams(lp);
            final int idx = i;
            chip.setOnClickListener(v -> { if (listener != null) listener.onPick(cand.word, cand.source); });
            row.addView(chip);
        }
        setVisibility(View.VISIBLE);
    }

    public void hide() { setVisibility(View.GONE); }
}
