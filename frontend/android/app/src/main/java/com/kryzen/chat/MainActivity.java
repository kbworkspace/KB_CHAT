package com.kryzen.chat;

import android.graphics.Color;
import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Phase 37.2: in-repo gallery-save plugin (MediaStore).
        registerPlugin(KronizenGalleryPlugin.class);
        super.onCreate(savedInstanceState);
        // Device header (status bar) blends into the app header: paint the
        // strip behind the clock/battery with the header color (#06060e =
        // default Midnight Purple bg) instead of the black/splash default,
        // so there is no visible color seam above the app header.
        int barColor = Color.parseColor("#06060e");
        getWindow().setStatusBarColor(barColor);
        getWindow().setNavigationBarColor(barColor);
        getWindow().getDecorView().setBackgroundColor(barColor);
    }
}
