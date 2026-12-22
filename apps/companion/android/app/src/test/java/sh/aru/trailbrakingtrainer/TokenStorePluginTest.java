package sh.aru.trailbrakingtrainer;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import org.junit.Test;

/** The sealing only. The Keystore and the file are checked on an emulator (docs/validation-log.md). */
public class TokenStorePluginTest {

    private static SecretKey newKey() throws Exception {
        KeyGenerator generator = KeyGenerator.getInstance("AES");
        generator.init(256);
        return generator.generateKey();
    }

    @Test
    public void opensWhatItSealed() throws Exception {
        SecretKey key = newKey();
        String sealed = TokenStorePlugin.seal(key, "Rig phone \u00e9");
        assertEquals("Rig phone \u00e9", TokenStorePlugin.open(key, sealed));
        // The bytes, not the Base64: there, plain text would not be recognizable, and "Rig" turns up by chance.
        assertFalse("encrypted", new String(Base64.getDecoder().decode(sealed), StandardCharsets.ISO_8859_1).contains("Rig phone"));
        assertNotEquals("a fresh IV every time", sealed, TokenStorePlugin.seal(key, "Rig phone \u00e9"));
    }

    @Test
    public void whatCanNeverBeOpenedIsNull() throws Exception {
        SecretKey key = newKey();
        String sealed = TokenStorePlugin.seal(key, "secret");
        assertNull("another key", TokenStorePlugin.open(newKey(), sealed));
        assertNull("changed", TokenStorePlugin.open(key, (sealed.charAt(0) == 'A' ? "B" : "A") + sealed.substring(1)));
        assertNull("cut short", TokenStorePlugin.open(key, "AAAA"));
        assertNull("not Base64", TokenStorePlugin.open(key, "?"));
        assertNull("no key any more", TokenStorePlugin.open(null, sealed));
    }
}
