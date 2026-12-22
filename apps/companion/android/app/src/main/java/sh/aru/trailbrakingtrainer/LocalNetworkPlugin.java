package sh.aru.trailbrakingtrainer;

import android.Manifest;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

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

    @PermissionCallback
    private void onRequested(PluginCall call) {
        check(call);
    }
}
