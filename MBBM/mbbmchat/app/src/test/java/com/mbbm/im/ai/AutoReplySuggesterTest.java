package com.mbbm.im.ai;

import org.junit.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

/** v1.38.0 AI 智能回复候选归一化：去序号 / 去空 / 去重 / 超长截断 / 最多 3 条。 */
public class AutoReplySuggesterTest {

    @Test
    public void stripsNumberPrefixes() {
        List<String> out = AutoReplySuggester.normalize(Arrays.asList(
                "1. 好的呀", "2、晚点再说", "3) 哈哈不错"
        ));
        assertEquals(Arrays.asList("好的呀", "晚点再说", "哈哈不错"), out);
    }

    @Test
    public void dropsEmptyAndWhitespace() {
        List<String> out = AutoReplySuggester.normalize(Arrays.asList(
                "   ", "", "1、好的", null
        ));
        assertEquals(Collections.singletonList("好的"), out);
    }

    @Test
    public void dedupesAndLimitsToThree() {
        List<String> out = AutoReplySuggester.normalize(Arrays.asList(
                "1、好的", "2. 好的", "3、哈哈", "4. 再来一个", "5、最后一个", "6、超了"
        ));
        assertEquals(3, out.size());
        assertEquals(Arrays.asList("好的", "哈哈", "再来一个"), out);
    }

    @Test
    public void truncatesOverlong() {
        String longOne = "1、" + new String(new char[30]).replace('\0', '很');
        List<String> out = AutoReplySuggester.normalize(Collections.singletonList(longOne));
        assertEquals(1, out.size());
        assertTrue(out.get(0).length() <= AutoReplySuggester.MAX_LEN);
    }

    @Test
    public void nullInputReturnsEmpty() {
        assertTrue(AutoReplySuggester.normalize(null).isEmpty());
        assertTrue(AutoReplySuggester.normalize(Collections.singletonList(null)).isEmpty());
    }
}
