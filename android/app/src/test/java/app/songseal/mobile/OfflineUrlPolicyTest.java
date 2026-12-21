package app.songseal.mobile;

import static org.junit.Assert.*;
import org.junit.Test;

public class OfflineUrlPolicyTest {
    @Test public void permitsBundledApplicationAndLocalMedia() {
        assertTrue(OfflineUrlPolicy.allowsNavigation("https://localhost/"));
        assertTrue(OfflineUrlPolicy.allowsRequest("https://localhost/assets/worker.js"));
        assertTrue(OfflineUrlPolicy.allowsRequest("blob:https://localhost/synthetic"));
        assertTrue(OfflineUrlPolicy.allowsRequest("data:image/png;base64,AA=="));
    }
    @Test public void rejectsExternalAndPrivilegedNavigation() {
        for (String url : new String[] {
            "https://example.com/", "https://localhost.example/", "https://localhost:444/",
            "https://user@localhost/", "http://localhost/", "file:///private", "file://server/share",
            "data:text/html,hello", "blob:https://localhost/document", "capacitor://external/",
            "javascript:alert(1)", "https://local host/"
        }) assertFalse(url, OfflineUrlPolicy.allowsNavigation(url));
    }
    @Test public void rejectsExternalAndMalformedResources() {
        for (String url : new String[] {
            "https://external.example/", "blob:https://external.example/synthetic",
            "file:///private", "https://localhost:444/", "https://user@localhost/", ""
        }) assertFalse(url, OfflineUrlPolicy.allowsRequest(url));
        assertFalse(OfflineUrlPolicy.allowsRequest(null));
    }
}
