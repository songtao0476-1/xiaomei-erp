package com.mbbm.im.util;

import org.junit.Test;
import static org.junit.Assert.*;

public class ContactHelperTest {
    @Test public void pin_4hex() { assertTrue(ContactHelper.isPinFormat("ABC1")); }
    @Test public void pin_8hex() { assertTrue(ContactHelper.isPinFormat("ABCDEF12")); }
    @Test public void pin_digitOnly() { assertTrue(ContactHelper.isPinFormat("1234")); }
    @Test public void notPin_3hex() { assertFalse(ContactHelper.isPinFormat("AB1")); }
    @Test public void notPin_9hex() { assertFalse(ContactHelper.isPinFormat("ABCDEF123")); }
    @Test public void notPin_lowercase() { assertFalse(ContactHelper.isPinFormat("abcd")); }
    @Test public void notPin_inviteCode() { assertFalse(ContactHelper.isPinFormat("INVITE-XYZ-1234")); }
    @Test public void notPin_withDash() { assertFalse(ContactHelper.isPinFormat("AB-CD")); }
    @Test public void notPin_empty() { assertFalse(ContactHelper.isPinFormat("")); }
    @Test public void notPin_null() { assertFalse(ContactHelper.isPinFormat(null)); }
}
