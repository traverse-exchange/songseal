package app.songseal.mobile;

import android.net.Uri;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;

public class MainActivity extends BridgeActivity {

    static boolean isAllowedOfflineUrl(String url) {
        if (url == null || url.isEmpty()) {
            return false;
        }
        if (url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("file:")) {
            return true;
        }
        Uri uri = Uri.parse(url);
        String scheme = uri.getScheme();
        if (scheme != null && scheme.equalsIgnoreCase("capacitor")) {
            return true;
        }
        String host = uri.getHost();
        if (scheme != null
                && scheme.equalsIgnoreCase("https")
                && host != null
                && (host.equalsIgnoreCase("localhost") || host.equals("127.0.0.1"))) {
            return true;
        }
        return false;
    }

    @Override
    public void onStart() {
        super.onStart();
        WebView webView = getBridge().getWebView();
        if (webView == null) {
            return;
        }
        webView.setWebViewClient(
                new BridgeWebViewClient(getBridge()) {
                    @Override
                    public WebResourceResponse shouldInterceptRequest(
                            WebView view, WebResourceRequest request) {
                        if (!isAllowedOfflineUrl(request.getUrl().toString())) {
                            return new WebResourceResponse(
                                    "text/plain",
                                    "UTF-8",
                                    new ByteArrayInputStream(
                                            "Blocked by Songseal offline policy".getBytes(
                                                    StandardCharsets.UTF_8)));
                        }
                        return super.shouldInterceptRequest(view, request);
                    }

                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                        if (!isAllowedOfflineUrl(request.getUrl().toString())) {
                            return true;
                        }
                        return super.shouldOverrideUrlLoading(view, request);
                    }
                });
    }
}