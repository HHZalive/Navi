package com.navi.assistant

import com.navi.assistant.bridge.NaviBridge
import com.navi.assistant.chat.AndroidTools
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
    fun desktopToolsAreGatedOnlyByExperimentalSwitch() {
        assertFalse(AndroidTools.desktopAllowed(false))
        assertTrue(AndroidTools.desktopAllowed(true))
    }
}