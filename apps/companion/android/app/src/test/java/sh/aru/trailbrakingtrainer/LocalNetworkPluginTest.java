package sh.aru.trailbrakingtrainer;

import static com.getcapacitor.PermissionState.DENIED;
import static com.getcapacitor.PermissionState.GRANTED;
import static com.getcapacitor.PermissionState.PROMPT;
import static com.getcapacitor.PermissionState.PROMPT_WITH_RATIONALE;
import static org.junit.Assert.assertEquals;

import org.junit.Test;

public class LocalNetworkPluginTest {

    @Test
    public void androidBefore17HasNoSuchPermissionSoAccessIsGranted() {
        // Android reports an unknown permission as not granted.
        assertEquals("granted", LocalNetworkPlugin.state(26, PROMPT));
        assertEquals("granted", LocalNetworkPlugin.state(36, DENIED));
    }

    @Test
    public void android17ReportsTheRealState() {
        assertEquals("granted", LocalNetworkPlugin.state(37, GRANTED));
        assertEquals("prompt", LocalNetworkPlugin.state(37, PROMPT));
        assertEquals("prompt", LocalNetworkPlugin.state(37, PROMPT_WITH_RATIONALE));
        assertEquals("denied", LocalNetworkPlugin.state(37, DENIED));
    }
}
