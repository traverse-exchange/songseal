package app.songseal.mobile;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Plugin.load runs during bridge construction, before loadWebView.
        registerPlugin(OfflineGuardPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
