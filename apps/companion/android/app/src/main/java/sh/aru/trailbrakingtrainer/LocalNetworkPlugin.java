package sh.aru.trailbrakingtrainer;

import android.Manifest;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.List;
import java.util.stream.Collectors;

/**
 * The permission an app that targets Android 17 (API 37) needs before any traffic to the local
 * network, WebRTC in the WebView included. JS side: src/native/localNetwork.ts. See ADR 0022.
 */
@CapacitorPlugin(
    name = "LocalNetwork",
    permissions = @Permission(alias = LocalNetworkPlugin.ALIAS, strings = Manifest.permission.ACCESS_LOCAL_NETWORK)
)
public class LocalNetworkPlugin extends Plugin {

    static final String ALIAS = "localNetwork";

    /** Before Android 17 the permission does not exist and the local network is open. */
    static String state(int sdk, PermissionState permission) {
        if (sdk < 37 || permission == PermissionState.GRANTED) return "granted";
        return permission == PermissionState.DENIED ? "denied" : "prompt";
    }

    private String state() {
        return state(Build.VERSION.SDK_INT, getPermissionState(ALIAS));
    }

    @PluginMethod
    public void check(PluginCall call) {
        call.resolve(new JSObject().put("state", state()));
    }

    /** Asks even after "denied": Android decides whether it still shows the prompt. */
    @PluginMethod
    public void request(PluginCall call) {
        if (state().equals("granted")) check(call);
        else requestPermissionForAlias(ALIAS, call, "onRequested");
    }

    /** Only IPv4: a phone changes its IPv6 addresses all the time, without leaving the network. */
    static String ipv4(List<InetAddress> all) {
        return all.stream().filter(Inet4Address.class::isInstance).map(InetAddress::getHostAddress).sorted().collect(Collectors.joining(","));
    }

    /** The phone's address now. The WebView can miss a change: see checkAddress in src/session.ts. */
    @PluginMethod
    public void address(PluginCall call) {
        ConnectivityManager cm = getContext().getSystemService(ConnectivityManager.class);
        LinkProperties p = cm.getLinkProperties(cm.getActiveNetwork());
        List<InetAddress> all = p == null ? List.of() : p.getLinkAddresses().stream().map(LinkAddress::getAddress).collect(Collectors.toList());
        call.resolve(new JSObject().put("address", ipv4(all)));
    }

    /** This app's page in Android's settings: Permissions, Nearby devices. */
    @PluginMethod
    public void openSettings(PluginCall call) {
        Uri app = Uri.fromParts("package", getContext().getPackageName(), null);
        getActivity().startActivity(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app));
        call.resolve();
    }

    @PermissionCallback
    private void onRequested(PluginCall call) {
        check(call);
    }
}
