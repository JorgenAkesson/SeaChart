package com.seachart.app;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayDeque;
import java.util.Deque;

@CapacitorPlugin(name = "ChartFolder")
public class ChartFolderPlugin extends Plugin {
    private static class Folder {
        final String id;
        final String path;

        Folder(String id, String path) {
            this.id = id;
            this.path = path;
        }
    }

    @PluginMethod
    public void select(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        startActivityForResult(call, intent, "folderSelected");
    }

    @ActivityCallback
    private void folderSelected(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK) {
            JSObject response = new JSObject();
            response.put("cancelled", true);
            response.put("files", new JSArray());
            call.resolve(response);
            return;
        }
        Intent data = result.getData();
        if (data == null || data.getData() == null) {
            call.reject("The folder picker returned no folder.");
            return;
        }
        Uri tree = data.getData();
        new Thread(() -> {
            try {
                JSArray files = new JSArray();
                JSArray folderPaths = new JSArray();
                String rootId = DocumentsContract.getTreeDocumentId(tree);
                Uri root = DocumentsContract.buildDocumentUriUsingTree(tree, rootId);
                String rootName;
                try (Cursor cursor = getContext().getContentResolver().query(root,
                        new String[] { DocumentsContract.Document.COLUMN_DISPLAY_NAME }, null, null, null)) {
                    if (cursor == null || !cursor.moveToFirst() || cursor.isNull(0) || cursor.getString(0).isEmpty()) {
                        throw new IllegalStateException("Cannot determine the selected folder name.");
                    }
                    rootName = cursor.getString(0);
                }
                Deque<Folder> folders = new ArrayDeque<>();
                folders.add(new Folder(rootId, rootName));
                String[] columns = {
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                    DocumentsContract.Document.COLUMN_SIZE
                };
                while (!folders.isEmpty()) {
                    Folder folder = folders.removeFirst();
                    Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder.id);
                    try (Cursor cursor = getContext().getContentResolver().query(children, columns, null, null, null)) {
                        if (cursor == null) throw new IllegalStateException("Cannot list the selected folder.");
                        while (cursor.moveToNext()) {
                            String id = cursor.getString(0);
                            String name = cursor.getString(1);
                            String mime = cursor.getString(2);
                            if (id == null || name == null || mime == null) {
                                throw new IllegalStateException("A folder entry is missing required information.");
                            }
                            if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) {
                                String path = folder.path + "/" + name;
                                folderPaths.put(path);
                                folders.addLast(new Folder(id, path));
                            } else {
                                JSObject file = new JSObject();
                                file.put("name", name);
                                file.put("relativePath", folder.path + "/" + name);
                                file.put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString());
                                if (!cursor.isNull(3) && cursor.getLong(3) >= 0) {
                                    file.put("size", cursor.getLong(3));
                                }
                                files.put(file);
                            }
                        }
                    }
                }
                JSObject response = new JSObject();
                response.put("cancelled", false);
                response.put("rootName", rootName);
                response.put("folders", folderPaths);
                response.put("files", files);
                call.resolve(response);
            } catch (Exception e) {
                call.reject("Cannot read the selected folder: " + e.getMessage(), e);
            }
        }).start();
    }
}
