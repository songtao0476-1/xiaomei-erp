package com.mbbm.im.fragment;

import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Bundle;
import android.view.LayoutInflater;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AlertDialog;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.fragment.app.Fragment;

import com.mbbm.im.R;
import com.mbbm.im.activity.LoginActivity;
import com.mbbm.im.activity.SettingsActivity;
import com.mbbm.im.activity.DevicesActivity;
import com.mbbm.im.api.MbbmClient;
import com.mbbm.im.model.User;
import com.mbbm.im.repository.ChatRepository;
import com.mbbm.im.util.AvatarLoader;
import com.mbbm.im.util.Pref;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;

public class MeFragment extends Fragment {
    private ChatRepository repo;
    private ActivityResultLauncher<String> avatarPicker;
    private EditText signEt;

    @Override
    public void onCreate(@Nullable Bundle b) {
        super.onCreate(b);
        avatarPicker = registerForActivityResult(new ActivityResultContracts.GetContent(), this::handleAvatar);
    }

    @Nullable
    @Override
    public View onCreateView(@NonNull LayoutInflater inf, @Nullable ViewGroup p, @Nullable Bundle b) {
        View v = inf.inflate(R.layout.fragment_me, p, false);
        repo = ChatRepository.get(requireContext());
        ImageView avatar = v.findViewById(R.id.img_avatar);
        TextView name = v.findViewById(R.id.tv_name);
        TextView pin = v.findViewById(R.id.tv_pin);
        TextView status = v.findViewById(R.id.tv_status);
        if (repo.me != null) {
            name.setText(repo.me.displayName());
            pin.setText("PIN: " + repo.me.pin);
            status.setText(repo.me.status != null && !repo.me.status.isEmpty() ? repo.me.status : "在线");
        }
        // 本地头像优先（设置头像后离线也可见）；否则走 v1.14.0 远程 AvatarLoader
        File local = new File(requireContext().getFilesDir(), "avatar.png");
        if (local.exists()) {
            Bitmap bmp = BitmapFactory.decodeFile(local.getAbsolutePath());
            if (bmp != null) avatar.setImageBitmap(bmp);
        } else if (repo.me != null) {
            AvatarLoader.load(avatar, com.mbbm.im.api.MbbmClient.get().getToken(),
                    repo.me.pin, repo.me.displayName());
        }
        LinearLayout settings = v.findViewById(R.id.row_settings);
        settings.setOnClickListener(x -> startActivity(new Intent(getActivity(), SettingsActivity.class)));
        LinearLayout devices = v.findViewById(R.id.row_devices);
        devices.setOnClickListener(x -> startActivity(new Intent(getActivity(), DevicesActivity.class)));
        LinearLayout rename = v.findViewById(R.id.row_rename);
        rename.setOnClickListener(x -> showRenameDialog());
        LinearLayout avatarRow = v.findViewById(R.id.row_avatar);
        avatarRow.setOnClickListener(x -> avatarPicker.launch("image/*"));
        LinearLayout statusRow = v.findViewById(R.id.row_status);
        statusRow.setOnClickListener(x -> showStatusDialog());
        LinearLayout logout = v.findViewById(R.id.row_logout);
        logout.setOnClickListener(x -> {
            repo.stopRealtime(); // v1.44.0：先断旧账号推送，防退出后仍收到旧 PIN 的事件
            Pref.clear(requireContext());
            Intent it = new Intent(getActivity(), LoginActivity.class);
            it.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);
            startActivity(it);
            requireActivity().finish();
        });
        return v;
    }

    /** 修改昵称（服务端 profile/name）。 */
    private void showRenameDialog() {
        if (repo.me == null) return;
        final EditText et = new EditText(getContext());
        et.setText(repo.me.displayName());
        et.setSelection(et.getText().length());
        new AlertDialog.Builder(getContext())
                .setTitle("修改昵称")
                .setView(et)
                .setPositiveButton("确定", (d, w) -> {
                    String n = et.getText().toString().trim();
                    if (n.isEmpty()) return;
                    repo.setProfileName(n, new MbbmClient.Callback<User>() {
                        @Override
                        public void onResult(User u) {
                            if (u != null && getView() != null) {
                                TextView name = getView().findViewById(R.id.tv_name);
                                if (name != null) name.setText(u.displayName());
                                ImageView av = getView().findViewById(R.id.img_avatar);
                                if (av != null && repo.me != null)
                                    AvatarLoader.load(av, com.mbbm.im.api.MbbmClient.get().getToken(),
                                            repo.me.pin, repo.me.displayName());
                            }
                            Toast.makeText(getContext(), "昵称已修改", Toast.LENGTH_SHORT).show();
                        }

                        @Override
                        public void onError(Exception e) {
                            Toast.makeText(getContext(), "修改失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                        }
                    });
                })
                .setNegativeButton("取消", null)
                .show();
    }

    /** 选取头像：本地保存 + 上传服务端（avatars/<pin>）。 */
    private void handleAvatar(Uri uri) {
        if (uri == null) return;
        try {
            Bitmap bm = android.provider.MediaStore.Images.Media.getBitmap(requireContext().getContentResolver(), uri);
            int w = bm.getWidth(), h = bm.getHeight();
            float scale = Math.min(1f, 512f / Math.max(w, h));
            Bitmap out = Bitmap.createScaledBitmap(bm, (int) (w * scale), (int) (h * scale), true);
            ByteArrayOutputStream baos = new ByteArrayOutputStream();
            out.compress(Bitmap.CompressFormat.PNG, 90, baos);
            final byte[] data = baos.toByteArray();
            // 本地落盘（离线可见）
            File f = new File(requireContext().getFilesDir(), "avatar.png");
            try (FileOutputStream fos = new FileOutputStream(f)) {
                fos.write(data);
            }
            ImageView avatar = getView() != null ? (ImageView) getView().findViewById(R.id.img_avatar) : null;
            if (avatar != null) avatar.setImageBitmap(BitmapFactory.decodeFile(f.getAbsolutePath()));
            // 上传服务端
            repo.uploadAvatar(data, "image/png", new MbbmClient.Callback<Boolean>() {
                @Override
                public void onResult(Boolean ok) {
                    Toast.makeText(getContext(), "头像已更新", Toast.LENGTH_SHORT).show();
                }

                @Override
                public void onError(Exception e) {
                    Toast.makeText(getContext(), "上传失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                }
            });
        } catch (Exception e) {
            Toast.makeText(getContext(), "头像读取失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
        }
    }

    /** 设置我的在线状态与个性签名（服务端 /api/status）。 */
    private void showStatusDialog() {
        if (repo.me == null) return;
        String[] opts = {"在线", "离开", "忙碌"};
        int cur = "away".equals(repo.me.status) ? 1 : ("busy".equals(repo.me.status) ? 2 : 0);
        final int[] sel = {cur};
        new AlertDialog.Builder(getContext())
                .setTitle("设置状态与个性签名")
                .setSingleChoiceItems(opts, cur, (d, w) -> sel[0] = w)
                .setView(makeSignInput())
                .setPositiveButton("确定", (d, w) -> {
                    String[] st = {"available", "away", "busy"};
                    String status = st[sel[0]];
                    String pm = signEt.getText().toString().trim();
                    repo.setStatus(status, pm, new MbbmClient.Callback<User>() {
                        @Override
                        public void onResult(User u) {
                            if (u != null && getView() != null) {
                                TextView t = getView().findViewById(R.id.tv_status);
                                if (t != null) t.setText(pm.isEmpty() ? status : (status + " · " + pm));
                            }
                            Toast.makeText(getContext(), "状态已更新", Toast.LENGTH_SHORT).show();
                        }

                        @Override
                        public void onError(Exception e) {
                            Toast.makeText(getContext(), "更新失败：" + e.getMessage(), Toast.LENGTH_SHORT).show();
                        }
                    });
                })
                .setNegativeButton("取消", null)
                .show();
    }

    private EditText makeSignInput() {
        signEt = new EditText(getContext());
        signEt.setHint("个性签名（≤120 字）");
        signEt.setMaxEms(120);
        if (repo.me != null && repo.me.personalMsg != null) signEt.setText(repo.me.personalMsg);
        return signEt;
    }
}
