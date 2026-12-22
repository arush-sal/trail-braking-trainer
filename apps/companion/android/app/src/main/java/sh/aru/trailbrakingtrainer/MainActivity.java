package sh.aru.trailbrakingtrainer;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(LocalNetworkPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
