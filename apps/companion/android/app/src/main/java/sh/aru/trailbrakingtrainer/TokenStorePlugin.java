package sh.aru.trailbrakingtrainer;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.security.ProviderException;
import java.util.Base64;
import javax.crypto.AEADBadTagException;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import org.json.JSONObject;

/**
 * Keeps the device token (ADR 0022): AES-256-GCM with a key that never leaves the Android Keystore,
 * the ciphertext in this app's private preferences. Any failure rejects. There is no plain fallback.
 * Each entry has its own key, so replacing a broken one costs only the entry being overwritten.
 * JS side: src/native/tokenStore.ts. Capacitor runs all calls on one background thread.
 */
@CapacitorPlugin(name = "TokenStore")
public class TokenStorePlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String CIPHER = "AES/GCM/NoPadding";
    private static final int IV_BYTES = 12;

    @PluginMethod
    public void get(PluginCall call) {
        run(call, name -> {
            String sealed = entries().getString(name, null);
            String value = sealed == null ? null : open(key(name), sealed);
            // Its key is gone or it is damaged, so nobody can read it any more: the app pairs again.
            if (sealed != null && value == null) save(entries().edit().remove(name));
            return new JSObject().put("value", value == null ? JSONObject.NULL : value);
        });
    }

    @PluginMethod
    public void set(PluginCall call) {
        run(call, name -> {
            String value = call.getString("value");
            if (value == null) throw new IllegalArgumentException("no value");
            String sealed;
            try {
                SecretKey key = key(name);
                sealed = seal(key == null ? newKey(name) : key, value);
            } catch (GeneralSecurityException | ProviderException e) {
                // The entry's key no longer works. Its old value is being overwritten, so start with a new one.
                sealed = seal(newKey(name), value);
            }
            save(entries().edit().putString(name, sealed));
            return new JSObject();
        });
    }

    @PluginMethod
    public void remove(PluginCall call) {
        run(call, name -> {
            save(entries().edit().remove(name));
            return new JSObject();
        });
    }

    private interface Work {
        JSObject on(String name) throws Exception;
    }

    private void run(PluginCall call, Work work) {
        try {
            String name = call.getString("key");
            if (name == null) throw new IllegalArgumentException("no key");
            call.resolve(work.on(name));
        } catch (Exception e) {
            call.reject("TokenStore: " + e, e);
        }
    }

    private SharedPreferences entries() {
        return getContext().getSharedPreferences("token_store", Context.MODE_PRIVATE);
    }

    private static void save(SharedPreferences.Editor edit) throws IOException {
        if (!edit.commit()) throw new IOException("not written");
    }

    /** null only when the Keystore answers that it has no such key; other trouble throws. */
    private static SecretKey key(String name) throws GeneralSecurityException, IOException {
        KeyStore store = KeyStore.getInstance(KEYSTORE);
        store.load(null);
        return (SecretKey) store.getKey("token_store." + name, null);
    }

    /** Replaces the entry's key, if it has one. */
    private static SecretKey newKey(String name) throws GeneralSecurityException {
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE);
        generator.init(
            new KeyGenParameterSpec.Builder("token_store." + name, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        );
        return generator.generateKey();
    }

    /** Base64 of the IV and the ciphertext. The Keystore picks the IV. */
    static String seal(SecretKey key, String value) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.ENCRYPT_MODE, key);
        byte[] iv = cipher.getIV();
        if (iv.length != IV_BYTES) throw new GeneralSecurityException("IV of " + iv.length + " bytes");
        byte[] text = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
        byte[] sealed = new byte[iv.length + text.length];
        System.arraycopy(iv, 0, sealed, 0, iv.length);
        System.arraycopy(text, 0, sealed, iv.length, text.length);
        return Base64.getEncoder().encodeToString(sealed);
    }

    /** null when this can never be opened: no key, another key, or damaged data. */
    static String open(SecretKey key, String sealed) throws GeneralSecurityException {
        if (key == null) return null;
        byte[] bytes;
        try {
            bytes = Base64.getDecoder().decode(sealed);
        } catch (IllegalArgumentException e) {
            return null;
        }
        if (bytes.length <= IV_BYTES) return null;
        Cipher cipher = Cipher.getInstance(CIPHER);
        cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, bytes, 0, IV_BYTES));
        try {
            return new String(cipher.doFinal(bytes, IV_BYTES, bytes.length - IV_BYTES), StandardCharsets.UTF_8);
        } catch (AEADBadTagException e) {
            return null;
        }
    }
}
