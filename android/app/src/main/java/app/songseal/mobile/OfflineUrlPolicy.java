package app.songseal.mobile;

import java.net.URI;
import java.net.URISyntaxException;

public final class OfflineUrlPolicy {
    private OfflineUrlPolicy() {}

    public static boolean allowsNavigation(String raw) {
        if (raw == null) return false;
        try {
            URI url = new URI(raw);
            return "https".equalsIgnoreCase(url.getScheme())
                    && "localhost".equalsIgnoreCase(url.getHost())
                    && url.getRawUserInfo() == null
                    && (url.getPort() == -1 || url.getPort() == 443);
        } catch (URISyntaxException ex) {
            return false;
        }
    }

    public static boolean allowsRequest(String raw) {
        if (raw == null) return false;
        if (raw.startsWith("data:")) return true;
        if (raw.startsWith("blob:")) return allowsNavigation(raw.substring(5));
        return allowsNavigation(raw);
    }
}
