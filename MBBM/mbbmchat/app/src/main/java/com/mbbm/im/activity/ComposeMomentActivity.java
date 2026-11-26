package com.mbbm.im.activity;

import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.View;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.Toast;

import androidx.activity.result.contract.ActivityResultContract;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;

import com.mbbm.im.R;
import com.mbbm.im.databinding.ActivityComposeMomentBinding;
import com.mbbm.im.net.ApiClient;
import com.mbbm.im.util.SessionPrefs;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.List;

public class ComposeMomentActivity extends AppCompatActivity {
    private static final int MAX_IMAGES = 9;
    private static final int MAX_DIM = 1080;
    private static final int QUALITY = 80;

    private ActivityComposeMomentBinding binding;
    private SessionPrefs sp;
    private String token;
    private final List<Uri> selected = new ArrayList<>();
    private final androidx.activity.result.ActivityResultLauncher<Void> pickLauncher =
            registerForActivityResult(new PickImagesMultiple(), this::onPicked);

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        binding = ActivityComposeMomentBinding.inflate(getLayoutInflater());
        setContentView(binding.getRoot());

        try {
            sp = SessionPrefs.create(this);
        } catch (Exception ignored) {
            sp = null;
        }
        token = sp != null ? sp.getToken() : null;
        // 回退：旧登录走 MbbmClient 内存 token
        if (token == null) token = com.mbbm.im.api.MbbmClient.get().getToken();

        binding.btnAdd.setOnClickListener(v -> {
            if (selected.size() >= MAX_IMAGES) {
                Toast.makeText(this, R.string.max_images, Toast.LENGTH_SHORT).show();
                return;
            }
            pickLauncher.launch(null);
        });
        binding.btnPublish.setOnClickListener(v -> publish());
        updateCounter();
    }

    private void onPicked(List<Uri> uris) {
        for (Uri u : uris) {
            if (selected.size() >= MAX_IMAGES) break;
            if (!selected.contains(u)) selected.add(u);
        }
        rebuildPreviews();
        updateCounter();
    }

    private void rebuildPreviews() {
        LinearLayout c = binding.previewContainer;
        c.removeAllViews();
        float density = c.getResources().getDisplayMetrics().density;
        int size = (int) (96 * density);
        for (int i = 0; i < selected.size(); i++) {
            final Uri u = selected.get(i);
            ImageView iv = new ImageView(this);
            iv.setScaleType(ImageView.ScaleType.CENTER_CROP);
            iv.setBackgroundResource(R.drawable.bg_card_rounded);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(size, size);
            lp.setMargins(0, 0, (int) (8 * density), 0);
            iv.setLayoutParams(lp);
            try {
                Bitmap bmp = MediaStore.Images.Media.getBitmap(getContentResolver(), u);
                iv.setImageBitmap(bmp);
            } catch (Exception ignored) {
                // 预览失败不影响选择
            }
            iv.setOnClickListener(v -> {
                selected.remove(u);
                rebuildPreviews();
                updateCounter();
            });
            c.addView(iv);
        }
    }

    private void updateCounter() {
        binding.tvCounter.setText(selected.size() + "/" + MAX_IMAGES);
    }

    private void publish() {
        String text = binding.etText.getText().toString().trim();
        if (text.isEmpty() && selected.isEmpty()) {
            Toast.makeText(this, R.string.no_text_no_image, Toast.LENGTH_SHORT).show();
            return;
        }
        binding.btnPublish.setEnabled(false);
        new Thread(() -> {
            try {
                List<String> b64 = new ArrayList<>();
                List<String> mime = new ArrayList<>();
                for (Uri u : selected) {
                    String s = uriToBase64(u, MAX_DIM, QUALITY);
                    if (s != null) {
                        b64.add(s);
                        mime.add("image/jpeg");
                    }
                }
                ApiClient.postMoment(token, text, b64, mime);
                runOnUiThread(() -> {
                    setResult(RESULT_OK);
                    finish();
                });
            } catch (final Exception e) {
                runOnUiThread(() -> {
                    Toast.makeText(this, R.string.moment_post_failed, Toast.LENGTH_SHORT).show();
                    binding.btnPublish.setEnabled(true);
                });
            }
        }).start();
    }

    private String uriToBase64(Uri uri, int maxDim, int quality) {
        try {
            Bitmap raw = MediaStore.Images.Media.getBitmap(getContentResolver(), uri);
            int w = raw.getWidth(), h = raw.getHeight();
            float scale = Math.min(1f, (float) maxDim / Math.max(w, h));
            int tw = Math.max(1, Math.round(w * scale));
            int th = Math.max(1, Math.round(h * scale));
            Bitmap bmp = Bitmap.createScaledBitmap(raw, tw, th, true);
            if (bmp != raw) raw.recycle();
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, quality, baos);
            bmp.recycle();
            return android.util.Base64.encodeToString(baos.toByteArray(), android.util.Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    /** 多选图片：ACTION_OPEN_DOCUMENT + EXTRA_ALLOW_MULTIPLE，结果归一化为 Uri 列表。 */
    public static final class PickImagesMultiple extends ActivityResultContract<Void, List<Uri>> {
        @NonNull
        @Override
        public Intent createIntent(@NonNull Context ctx, Void input) {
            Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType("image/*");
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            return i;
        }

        @Override
        public List<Uri> parseResult(int resultCode, @Nullable Intent intent) {
            List<Uri> out = new ArrayList<>();
            if (intent == null || resultCode != androidx.appcompat.app.AppCompatActivity.RESULT_OK) return out;
            if (intent.getClipData() != null) {
                ClipData cd = intent.getClipData();
                for (int i = 0; i < cd.getItemCount(); i++) out.add(cd.getItemAt(i).getUri());
            } else if (intent.getData() != null) {
                out.add(intent.getData());
            }
            return out;
        }
    }
}
