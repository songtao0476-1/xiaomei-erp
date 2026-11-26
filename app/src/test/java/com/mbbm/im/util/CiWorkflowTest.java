package com.mbbm.im.util;

import org.junit.Test;

import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;

import static org.junit.Assert.*;

/** GitHub Actions 门禁：CI 版本校验必须动态读 build.gradle，禁止再次写死历史版本。 */
public class CiWorkflowTest {

    private static final Pattern HARDCODED_VERSION = Pattern.compile("v[0-9]+\\.[0-9]+\\.[0-9]+");

    @Test
    public void C1_workflowMustReadVersionDynamically() {
        String wf = readSource(".github/workflows/android-build.yml");
        assertFalse("判据必须能读到 workflow，否则空跑", wf.isEmpty());
        assertTrue("必须存在从 build.gradle 读取版本的步骤",
                wf.contains("Read version from build.gradle"));
        assertTrue("必须用 versionName 作为真相源", wf.contains("versionName"));
        assertTrue("版本必须写入 GITHUB_OUTPUT 供后续步骤消费", wf.contains("GITHUB_OUTPUT"));
        assertTrue("Verify 步骤必须通过环境变量拿到动态版本", wf.contains("steps.version.outputs.ver"));
        assertTrue("APK 校验必须按动态版本匹配文件名", wf.contains("v${VER}.apk"));
    }

    @Test
    public void C2_noHardcodedVersionAnywhere() {
        String wf = readSource(".github/workflows/android-build.yml");
        java.util.regex.Matcher m = HARDCODED_VERSION.matcher(wf);
        assertFalse("CI 不得出现任何形如 v1.42.0 的硬编码版本（下次发版必红）", m.find());
        assertTrue("Upload 的 artifact 名称也必须动态带版本",
                wf.contains("mbbm-im-v${{ steps.version.outputs.ver }}-debug"));
    }

    @Test
    public void C3_workflowStillRunsTestsAndAssembles() {
        String wf = readSource(".github/workflows/android-build.yml");
        assertTrue("CI 必须跑单测", wf.contains("./gradlew testDebugUnitTest"));
        assertTrue("CI 必须编译 APK", wf.contains("./gradlew assembleDebug"));
        assertTrue("CI 必须上传产物", wf.contains("actions/upload-artifact@v4"));
    }

    private static String readSource(String rel) {
        java.io.File f = new java.io.File(rel);
        if (!f.exists()) f = new java.io.File("../" + rel);
        if (!f.exists()) f = new java.io.File("../../" + rel);
        if (!f.exists()) return "";
        try {
            return new String(java.nio.file.Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
        } catch (Exception ignored) {
            return "";
        }
    }
}
