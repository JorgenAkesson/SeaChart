package com.seachart.app;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.SocketTimeoutException;

@CapacitorPlugin(name = "AisConnection")
public class AisConnectionPlugin extends Plugin {
    private volatile Socket socket;
    private volatile int generation;
    private String session;
    private String host;
    private int port;
    private boolean enabled;

    @PluginMethod
    public synchronized void start(PluginCall call) {
        String nextHost = call.getString("host");
        String nextSession = call.getString("session");
        Integer nextPort = call.getInt("port");
        if (nextHost == null || !nextHost.matches("[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}") ||
                nextSession == null || nextPort == null || nextPort < 1 || nextPort > 65535) {
            call.reject("Invalid AIS host, port or session.");
            return;
        }
        closeConnection();
        session = nextSession;
        host = nextHost;
        port = nextPort;
        enabled = true;
        launch();
        call.resolve();
    }

    @PluginMethod
    public synchronized void stop(PluginCall call) {
        if (call.getString("session", "").equals(session)) {
            enabled = false;
            closeConnection();
        }
        call.resolve();
    }

    private void closeConnection() {
        generation++;
        Socket current = socket;
        socket = null;
        if (current != null) {
            try { current.close(); }
            catch (java.io.IOException e) { android.util.Log.e("SeaChartAIS", "Cannot close AIS socket", e); }
        }
    }

    private synchronized void launch() {
        closeConnection();
        final int run = generation;
        final String id = session;
        final String address = host;
        final int remotePort = port;
        new Thread(() -> receive(run, id, address, remotePort), "SeaChartAIS").start();
    }

    private void status(String id, String state, String message) {
        JSObject event = new JSObject();
        event.put("session", id);
        event.put("state", state);
        event.put("message", message);
        notifyListeners("status", event);
    }

    private void receive(int run, String id, String address, int remotePort) {
        while (run == generation) {
            status(id, "connecting", "Connecting to " + address + ":" + remotePort);
            try (Socket current = new Socket()) {
                synchronized (this) {
                    if (run != generation) return;
                    socket = current;
                }
                ConnectivityManager manager = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
                Network wifi = null;
                for (Network network : manager.getAllNetworks()) {
                    NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
                    if (capabilities != null && capabilities.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                        wifi = network;
                        break;
                    }
                }
                if (wifi == null) throw new java.io.IOException("Connect the device to the receiver's Wi-Fi network.");
                wifi.bindSocket(current);
                current.connect(new InetSocketAddress(wifi.getByName(address), remotePort), 5000);
                current.setSoTimeout(250);
                if (run != generation) return;
                status(id, "connected", "Connected; waiting for AIS sentences.");
                InputStream input = current.getInputStream();
                byte[] buffer = new byte[4096];
                StringBuilder line = new StringBuilder();
                JSArray lines = new JSArray();
                long flushed = System.currentTimeMillis();
                while (run == generation) {
                    int count;
                    try { count = input.read(buffer); }
                    catch (SocketTimeoutException e) { count = 0; }
                    if (count < 0) throw new java.io.IOException("The AIS receiver closed the connection.");
                    for (int i = 0; i < count; i++) {
                        int c = buffer[i] & 255;
                        if (c == '\n') {
                            if (line.length() > 0) lines.put(line.toString());
                            line.setLength(0);
                        } else if (c != '\r') {
                            if (line.length() >= 4096) throw new java.io.IOException("NMEA line exceeds 4096 characters.");
                            line.append((char) c);
                        }
                    }
                    long now = System.currentTimeMillis();
                    if (lines.length() > 0 && (lines.length() >= 100 || now - flushed >= 250)) {
                        JSObject event = new JSObject();
                        event.put("session", id);
                        event.put("lines", lines);
                        notifyListeners("sentences", event);
                        lines = new JSArray();
                        flushed = now;
                    }
                }
            } catch (Exception e) {
                if (run != generation) return;
                status(id, "disconnected", "AIS connection unavailable: " + e.getMessage() + " Retrying in 3 seconds.");
            } finally {
                synchronized (this) { if (run == generation) socket = null; }
            }
            try { Thread.sleep(3000); }
            catch (InterruptedException e) { Thread.currentThread().interrupt(); return; }
        }
    }

    @Override
    protected synchronized void handleOnPause() {
        closeConnection();
        if (enabled) status(session, "paused", "AIS paused while the app is in the background.");
    }

    @Override
    protected synchronized void handleOnResume() {
        if (enabled) launch();
    }

    @Override
    protected synchronized void handleOnDestroy() {
        enabled = false;
        closeConnection();
    }
}
