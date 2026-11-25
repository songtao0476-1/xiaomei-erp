package com.mbbm.im.activity;

import android.content.ContentValues;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.provider.MediaStore;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.widget.ImageButton;
import android.widget.TextView;
import android.widget.Toast;

import androidx.appcompat.app.AppCompatActivity;

import com.mbbm.im.R;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.widget.ZoomImageView;

import java.io.OutputStream;

/**
 * 全屏看图：双指缩放 / 双击放大 / 保存到相册。
 * 支持单图（EXTRA_URL）与多图（EXTRA_URLS + EXTRA_INDEX，底部左右切换 + 页码指示）。
 */
public class ImageViewerActivity extends AppCompatActivity {
    public static final String EXTRA_URL = "url";
    public static final String EXTRA_URLS = "urls";
    public static final String EXTRA_INDEX = "index";
    /** v1.39.0：E2EE 图片按消息 id 从 Repository 取解密字节（单图模式，零明文落盘）。 */
    public static final String EXTRA_ENC_MSG_ID = "enc_msg_id";
    /** v1.41.0：E2EE 多图——与 EXTRA_URLS/EXTRA_INDEX 等长的消息 id 数组；对应项非空即走字节模式。 */
    public static final String EXTRA_ENC_MSG_IDS = "enc_msg_ids";

    private ZoomImageView img;
    private ImageButton btnPrev;
    private ImageButton btnNext;
    private TextView tvIndex;

    private String[] urls;    // 多图模式：全部图片 URL
    private String[] encIds;  // v1.41.0：多图逐项 E2EE 标记（与 urls 等长，非 E2EE 项为空串）
    private String encMsgId;  // v1.39.0：E2EE 字节模式的消息 id（非空时不走 URL 网络加载）
    private int index = 0;   // 当前下标
    private boolean loadErrorToasted = false; // v1.32.0 失败 toast 防抖：连续失败只提示一次

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        setContentView(R.layout.activity_image_viewer);
        img = findViewById(R.id.img_viewer);
        ImageButton back = findViewById(R.id.btn_back);
        TextView save = findViewById(R.id.btn_save);
        btnPrev = findViewById(R.id.btn_prev);
        btnNext = findViewById(R.id.btn_next);
        tvIndex = findViewById(R.id.tv_index);

        String[] multi = getIntent().getStringArrayExtra(EXTRA_URLS);
        String[] multiEnc = getIntent().getStringArrayExtra(EXTRA_ENC_MSG_IDS);
        String single = getIntent().getStringExtra(EXTRA_URL);
        encMsgId = getIntent().getStringExtra(EXTRA_ENC_MSG_ID);
        if (encMsgId != null && !encMsgId.isEmpty()) {
            urls = new String[]{single != null ? single : ""};
            encIds = new String[]{encMsgId};
            index = 0;
        } else if (multi != null && multi.length > 0) {
            urls = multi;
            encIds = (multiEnc != null && multiEnc.length == multi.length)
                    ? multiEnc : new String[multi.length];
            index = Math.max(0, Math.min(getIntent().getIntExtra(EXTRA_INDEX, 0), urls.length - 1));
        } else if (single != null && !single.isEmpty()) {
            urls = new String[]{single};
            index = 0;
        } else {
            Toast.makeText(this, "无图片数据", Toast.LENGTH_SHORT).show();
            finish();
            return;
        }

        back.setOnClickListener(v -> finish());
        save.setOnClickListener(v -> saveCurrent());
        btnPrev.setOnClickListener(v -> step(-1));
        btnNext.setOnClickListener(v -> step(1));
        updatePager();
        load();
    }

    private void step(int delta) {
        if (urls == null) return;
        int next = index + delta;
        if (next < 0 || next >= urls.length) return;
        index = next;
        updatePager();
        load();
    }

    private void updatePager() {
        boolean multi = urls != null && urls.length > 1;
        btnPrev.setVisibility(multi ? android.view.View.VISIBLE : android.view.View.GONE);
        btnNext.setVisibility(multi ? android.view.View.VISIBLE : android.view.View.GONE);
        tvIndex.setVisibility(multi ? android.view.View.VISIBLE : android.view.View.GONE);
        if (multi) {
            btnPrev.setEnabled(index > 0);
            btnNext.setEnabled(index < urls.length - 1);
            tvIndex.setText((index + 1) + " / " + urls.length);
        }
    }

    private void load() {
        final String url = urls[index];
        // v1.41.0：多图逐项判断——E2EE 项按消息 id 解密，普通项仍走 URL；单图 encMsgId 保持兼容。
        final String encId = com.mbbm.im.util.UxLogic.encIdAt(encIds, index, encMsgId);
        if (encId != null && !encId.isEmpty()) {
            // E2EE 字节模式：从本地库按 id 取密文来源，会话密钥解密后内存解码（零明文落盘）。
            final String key = "enc:" + encId;
            img.setTag(R.id.tag_image_url, key);
            final com.mbbm.im.repository.ChatRepository repo =
                    com.mbbm.im.repository.ChatRepository.get(getApplicationContext());
            com.mbbm.im.util.ImageLoader.get().loadBytes(this, img, encId,
                    () -> repo.openFileBytesById(encId), 0, 0);
            return;
        }
        // v1.32.0：始终以 tag 标记当前目标 URL ——
        // (a) 防快速连点翻页时在途的旧图回调把旧图覆盖到新 index（翻页竞态错位）；
        // (b) 无缓存时就绪前保留上一张（不黑屏闪断），仅当新图回调 tag 匹配才替换。
        img.setTag(R.id.tag_image_url, url);
        // v1.32.0 翻页预加载：对相邻图发起静默 prefetch（幂等，已在途/已缓存自然共享、不重复下载），
        // step 切换时优先命中缓存即时回显。区别于「等当前帧成功后再触发」，把预加载提前到 load()
        // 起点，能覆盖快速连点翻页的竞态窗口。
        for (int i : PagerLogic.prefetchIndexes(index, urls.length)) {
            com.mbbm.im.util.ImageLoader.get().prefetch(this, urls[i], 0, 0);
        }
        // v1.30.0：统一走 ImageLoader（磁盘缓存 + 超大保护），step 切换不重复下载
        com.mbbm.im.util.ImageLoader.get().fetch(this, url, new com.mbbm.im.util.ImageLoader.BitmapCallback() {
            @Override
            public void onResult(android.graphics.Bitmap bmp) {
                Object cur = img.getTag(R.id.tag_image_url);
                if (!url.equals(cur)) return; // 已被翻页取代，丢弃本次结果（防错位回设）
                img.setImageBitmap(bmp);
                loadErrorToasted = false;     // 成功一次即复位，允许新一轮失败再次提示
            }

            @Override
            public void onError(Exception e) {
                Object cur = img.getTag(R.id.tag_image_url);
                if (!url.equals(cur)) return;
                // v1.32.0 失败 toast 防抖：同一段连续失败只提示一次，避免连续翻页时 toast 堆积
                if (!loadErrorToasted) {
                    loadErrorToasted = true;
                    Toast.makeText(ImageViewerActivity.this, "图片加载失败", Toast.LENGTH_SHORT).show();
                }
            }
        });
    }

    private void saveCurrent() {
        final String encId = com.mbbm.im.util.UxLogic.encIdAt(encIds, index, encMsgId);
        if (encId != null && !encId.isEmpty()) {
            // v1.41.0：E2EE 图从未落磁盘缓存，原 getDiskFile 路径必然失败。
            // 用户点「保存」是明确导出意图——从内存解密字节写入相册（非自动缓存）。
            MbbmClient.get().runInBg(() -> {
                try {
                    final com.mbbm.im.repository.ChatRepository repo =
                            com.mbbm.im.repository.ChatRepository.get(getApplicationContext());
                    byte[] plain = repo.openFileBytesById(encId);
                    com.mbbm.im.model.Message msg = repo.findMessageById(encId);
                    String mime = (msg != null && msg.mime != null && msg.mime.startsWith("image/"))
                            ? msg.mime : "image/jpeg";
                    String ext = "png".equals(mime) ? ".png" : ("webp".equals(mime) ? ".webp" : ".jpg");
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Images.Media.DISPLAY_NAME, "MBBM_" + System.currentTimeMillis() + ext);
                    v.put(MediaStore.Images.Media.MIME_TYPE, mime);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/MBBM");
                    }
                    Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                    if (uri == null) throw new RuntimeException("insert failed");
                    OutputStream os = getContentResolver().openOutputStream(uri);
                    if (os == null) throw new RuntimeException("open output failed");
                    os.write(plain);
                    os.close();
                    MbbmClient.get().runOnUi(() -> Toast.makeText(this, "已保存到相册/MBBM", Toast.LENGTH_SHORT).show());
                } catch (Exception e) {
                    MbbmClient.get().runOnUi(() -> Toast.makeText(this, "保存失败：" + e.getMessage(), Toast.LENGTH_SHORT).show());
                }
            });
            return;
        }
        final String url = urls[index];
        MbbmClient.get().runInBg(() -> {
            try {
                // v1.30.0：优先取 ImageLoader 磁盘缓存原图，未下载则触发下载
                java.io.File f = com.mbbm.im.util.ImageLoader.get().getDiskFile(this, url);
                // v1.32.0 保存防 OOM：先仅读边界取出真实尺寸，再按单边 MAX_DIM 上限采样解码，
                // 与 ImageLoader.decodeSampled 用同一 inSampleSizeFor 口径（UI 展示与落盘存档一致），
                // 避免大图用 BitmapFactory.decodeFile 全尺寸解码触发 OOM。
                BitmapFactory.Options bound = new BitmapFactory.Options();
                bound.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(f.getAbsolutePath(), bound);
                int sample = com.mbbm.im.util.ImageLoader.inSampleSizeFor(
                        bound.outWidth, bound.outHeight, com.mbbm.im.util.ImageLoader.MAX_DIM);
                BitmapFactory.Options dec = new BitmapFactory.Options();
                dec.inSampleSize = sample;
                Bitmap bmp = BitmapFactory.decodeFile(f.getAbsolutePath(), dec);
                if (bmp == null) throw new RuntimeException("decode fail");
                ContentValues v = new ContentValues();
                v.put(MediaStore.Images.Media.DISPLAY_NAME, "MBBM_" + System.currentTimeMillis() + ".jpg");
                v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    v.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/MBBM");
                }
                Uri uri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
                if (uri == null) throw new RuntimeException("insert failed");
                OutputStream os = getContentResolver().openOutputStream(uri);
                bmp.compress(Bitmap.CompressFormat.JPEG, 90, os);
                if (os != null) os.close();
                bmp.recycle();
                MbbmClient.get().runOnUi(() -> Toast.makeText(this, "已保存到相册/MBBM", Toast.LENGTH_SHORT).show());
            } catch (Exception e) {
                MbbmClient.get().runOnUi(() -> Toast.makeText(this, "保存失败：" + e.getMessage(), Toast.LENGTH_SHORT).show());
            }
        });
    }
}
