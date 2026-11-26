package com.mbbm.im.model;

/** 集群用户 / 联系人。 */
public class User {
    public String pin;
    public String name;
    public String color;
    public String status;
    public boolean online;
    public String pubkey;   // E2EE 公钥（SPKI base64），来自服务端 /api/bootstrap
    public String personalMsg;   // 个性签名（步骤0：旧树 MbbmClient.bootstrap() 引用，须补字段方可编译）

    public User() {}

    public User(String pin, String name) {
        this.pin = pin;
        this.name = name;
    }

    public String displayName() {
        if (name != null && !name.isEmpty()) return name;
        return pin != null ? pin : "?";
    }
}
