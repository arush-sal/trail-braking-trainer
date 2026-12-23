package sh.aru.trailbrakingtrainer;

import static com.getcapacitor.PermissionState.DENIED;
import static com.getcapacitor.PermissionState.GRANTED;
import static com.getcapacitor.PermissionState.PROMPT;
import static com.getcapacitor.PermissionState.PROMPT_WITH_RATIONALE;
import static org.junit.Assert.assertEquals;

import java.net.InetAddress;
import java.util.List;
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

    @Test
    public void addressIsTheIpv4OneSoRotatingIpv6AddressesDoNotCount() throws Exception {
        InetAddress v4 = InetAddress.getByName("192.168.1.35"), v6 = InetAddress.getByName("fd00::1");
        assertEquals("192.168.1.35", LocalNetworkPlugin.ipv4(List.of(v6, v4)));
        assertEquals("", LocalNetworkPlugin.ipv4(List.of(v6)));
        // The same addresses in another order are no change.
        InetAddress other = InetAddress.getByName("10.0.0.5");
        assertEquals(LocalNetworkPlugin.ipv4(List.of(other, v4)), LocalNetworkPlugin.ipv4(List.of(v4, other)));
    }
}
