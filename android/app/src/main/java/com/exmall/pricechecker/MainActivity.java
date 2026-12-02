package com.exmall.pricechecker;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(RawHttpPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
