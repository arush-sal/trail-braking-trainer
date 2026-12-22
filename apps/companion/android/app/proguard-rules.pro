# ML Kit is left out on purpose (build.gradle). Only the scanner library's unused ML Kit helper refers
# to it. Listed one by one, so a new reference fails the build instead of the app.
-dontwarn com.google.android.gms.tasks.OnFailureListener
-dontwarn com.google.android.gms.tasks.OnSuccessListener
-dontwarn com.google.android.gms.tasks.Task
-dontwarn com.google.mlkit.vision.barcode.BarcodeScanner
-dontwarn com.google.mlkit.vision.barcode.BarcodeScannerOptions
-dontwarn com.google.mlkit.vision.barcode.BarcodeScannerOptions$Builder
-dontwarn com.google.mlkit.vision.barcode.BarcodeScanning
-dontwarn com.google.mlkit.vision.barcode.common.Barcode
-dontwarn com.google.mlkit.vision.common.InputImage
