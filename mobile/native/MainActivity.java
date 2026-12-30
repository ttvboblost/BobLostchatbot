package com.boblost.chatbot;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OwnerAccessPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
