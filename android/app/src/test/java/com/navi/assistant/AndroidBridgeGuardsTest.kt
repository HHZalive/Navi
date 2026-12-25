package com.navi.assistant

import com.navi.assistant.bridge.NaviBridge
import com.navi.assistant.media.AttachmentHandler
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidBridgeGuardsTest {
    @Test
    fun closeSettingsPageMatchUsesActualSettingsFileName() {
        assertTrue(NaviBridge.canCloseSettingsPage("settings.html"))
        assertFalse(NaviBridge.canCloseSettingsPage("settings"))
        assertFalse(NaviBridge.canCloseSettingsPage("index.html"))
    }

    @Test
    fun documentIdUnderTreeHandlesVolumeRootAndChildBoundaries() {
        assertTrue(AttachmentHandler.isDocumentIdUnderTree("primary:", "primary:a.txt"))
        assertTrue(AttachmentHandler.isDocumentIdUnderTree("primary:", "primary:Download/a.txt"))
        assertFalse(AttachmentHandler.isDocumentIdUnderTree("primary:", "primary2:a.txt"))
        assertFalse(AttachmentHandler.isDocumentIdUnderTree("primary:", "primary:"))

        assertTrue(AttachmentHandler.isDocumentIdUnderTree("primary:Documents", "primary:Documents"))
        assertTrue(AttachmentHandler.isDocumentIdUnderTree("primary:Documents", "primary:Documents/sub/a.txt"))
        assertFalse(AttachmentHandler.isDocumentIdUnderTree("primary:Documents", "primary:Documents2/a.txt"))
        assertFalse(AttachmentHandler.isDocumentIdUnderTree("primary:Documents", "primary:DocumentsSibling/a.txt"))
    }
}
