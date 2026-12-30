package com.boblost.chatbot;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import org.json.JSONObject;

@CapacitorPlugin(name = "OwnerAccess")
public class OwnerAccessPlugin extends Plugin {
    private static final String ALIAS = "boblost.owner.v1";
    private static final String PREFS = "owner_access";
    private static final String ENTRY = "encrypted_access";

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private KeyStore keyStore() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }

    private SecretKey key(boolean create) throws Exception {
        KeyStore store = keyStore();
        if (!store.containsAlias(ALIAS)) {
            if (!create) throw new IllegalStateException("Missing device key");
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
            return generator.generateKey();
        }
        return (SecretKey) store.getKey(ALIAS, null);
    }

    @PluginMethod
    public synchronized void get(PluginCall call) {
        try {
            String stored = prefs().getString(ENTRY, null);
            if (stored == null) { call.resolve(new JSObject()); return; }
            JSONObject envelope = new JSONObject(stored);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(false),
                new GCMParameterSpec(128, Base64.decode(envelope.getString("iv"), Base64.NO_WRAP)));
            byte[] plain = cipher.doFinal(Base64.decode(envelope.getString("data"), Base64.NO_WRAP));
            JSONObject saved = new JSONObject(new String(plain, StandardCharsets.UTF_8));
            JSObject result = new JSObject();
            result.put("serverUrl", saved.getString("serverUrl"));
            result.put("token", saved.getString("token"));
            call.resolve(result);
        } catch (Exception error) { call.reject("Armazenamento seguro indisponível."); }
    }

    @PluginMethod
    public synchronized void save(PluginCall call) {
        try {
            String url = call.getString("serverUrl");
            String token = call.getString("token");
            URI uri = new URI(url);
            if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null
                || uri.getQuery() != null || uri.getFragment() != null
                || (uri.getPath() != null && !uri.getPath().isEmpty() && !"/".equals(uri.getPath()))
                || token == null || !token.matches("bl_device_[A-Za-z0-9_-]{43}")) {
                call.reject("Credencial inválida.");
                return;
            }
            JSONObject plain = new JSONObject();
            plain.put("serverUrl", url);
            plain.put("token", token);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key(true));
            byte[] encrypted = cipher.doFinal(plain.toString().getBytes(StandardCharsets.UTF_8));
            JSONObject envelope = new JSONObject();
            envelope.put("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP));
            envelope.put("data", Base64.encodeToString(encrypted, Base64.NO_WRAP));
            if (!prefs().edit().putString(ENTRY, envelope.toString()).commit()) {
                call.reject("Falha ao salvar credencial.");
                return;
            }
            call.resolve();
        } catch (Exception error) { call.reject("Armazenamento seguro indisponível."); }
    }

    @PluginMethod
    public synchronized void clear(PluginCall call) {
        try {
            if (!prefs().edit().remove(ENTRY).commit()) throw new IllegalStateException("Cannot clear");
            keyStore().deleteEntry(ALIAS);
            call.resolve();
        } catch (Exception error) { call.reject("Falha ao redefinir credencial."); }
    }
}
