package com.mbbm.im.util;

/**
 * 内存字节媒体源：把解密后的语音字节提供给 MediaDataSource，全程不落磁盘（零明文落盘）。
 * 纯 Java 实现，JVM 单测直接调用 readAt/size/close 的真实逻辑。
 *
 * 注意 MediaPlayer 会并发调用 readAt；本类只读不可变数组，close() 后置 closed 标志，
 * 之后 size()=0、readAt()=-1，避免播放器复用已释放缓冲。
 */
public final class BytesMediaSource {
    private final byte[] data;
    private volatile boolean closed;

    public BytesMediaSource(byte[] data) {
        if (data == null) throw new IllegalArgumentException("data 不可为空");
        this.data = data;
    }

    public long size() {
        return closed ? 0L : data.length;
    }

    /**
     * 从 position 读至多 size 字节写入 buffer[offsetAtBuffer..]。
     * EOF 或 size=0 返回 -1（MediaDataSource 约定）；越界参数抛 IndexOutOfBoundsException。
     */
    public int readAt(long position, byte[] buffer, int offsetAtBuffer, int size) {
        if (buffer == null) throw new IllegalArgumentException("buffer 不可为空");
        if (offsetAtBuffer < 0 || size < 0 || offsetAtBuffer > buffer.length - size) {
            throw new IndexOutOfBoundsException("buffer 区间越界");
        }
        if (closed || size == 0 || position < 0 || position >= data.length) return -1;
        int n = (int) Math.min((long) size, data.length - position);
        System.arraycopy(data, (int) position, buffer, offsetAtBuffer, n);
        return n;
    }

    public void close() {
        closed = true;
    }

    public boolean isClosed() {
        return closed;
    }
}
