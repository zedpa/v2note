package com.v2note.app;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Bundle;

public final class AccessibilityCaptureActivity extends Activity {
    static final String EXTRA_SKIP_STARTUP_PERMISSIONS = "com.v2note.app.extra.SKIP_STARTUP_PERMISSIONS";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (!hasMicrophonePermission()) {
            openCapture(false);
            return;
        }

        // A shortcut intent alone cannot establish consent to use the microphone.
        new AlertDialog.Builder(this)
            .setTitle(R.string.accessibility_capture_label)
            .setItems(
                new CharSequence[] {
                    getText(R.string.accessibility_capture_voice),
                    getText(R.string.accessibility_capture_text)
                },
                (dialog, which) -> openCapture(which == 0))
            .setNegativeButton(android.R.string.cancel, (dialog, which) -> finish())
            .setOnCancelListener(dialog -> finish())
            .show();
    }

    private boolean hasMicrophonePermission() {
        return checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    private void openCapture(boolean voiceRequested) {
        boolean voice = voiceRequested && hasMicrophonePermission();
        Uri captureUri = Uri.parse(voice ? "v2note://capture/voice" : "v2note://capture/text");
        Intent intent = new Intent(Intent.ACTION_VIEW, captureUri);
        intent.setClass(this, MainActivity.class);
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        intent.putExtra(EXTRA_SKIP_STARTUP_PERMISSIONS, true);
        startActivity(intent);
        finish();
    }
}
