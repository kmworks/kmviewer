fn main() {
    // unrar_sys calls Win32 Registry and CryptoAPI functions on Windows.
    #[cfg(target_os = "windows")]
    println!("cargo:rustc-link-lib=advapi32");
}
