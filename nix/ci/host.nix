{ pkgs, root, tools, sdk, avm12 ? false }:

let
  lib = pkgs.lib;
  rustPlatform = pkgs.makeRustPlatform {
    cargo = tools.rust198;
    rustc = tools.rust198;
  };
  standRoot = root + "/tools/contracts/adapters/acki/stand";
  bundle = if avm12 then sdk.sdk080 else sdk.sdk077;
  lock = standRoot + (if avm12 then "/Cargo.avm12.lock" else "/Cargo.lock");
  source = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (standRoot + "/Cargo.toml")
      lock
      (standRoot + "/profile.py")
      (standRoot + "/src")
    ];
  };
in
rustPlatform.buildRustPackage {
  pname = "rattle-avm-stand";
  version = "0.1.0";
  src = source;
  sourceRoot = "source/tools/contracts/adapters/acki/stand";
  cargoRoot = ".";
  cargoLock.lockFile = lock;
  buildFeatures = lib.optional avm12 "avm12";

  nativeBuildInputs = [ pkgs.pkg-config pkgs.cmake pkgs.perl pkgs.python3 ];
  buildInputs = [ pkgs.openssl pkgs.zlib pkgs.libffi ];

  postPatch = lib.optionalString avm12 ''
    cp Cargo.avm12.lock Cargo.lock
    substituteInPlace Cargo.toml --replace-fail '=48.0.8' '=48.0.12'
  '' + ''
    substituteInPlace Cargo.toml \
      --replace-fail '../host/node/libs/' '${bundle}/host/node/libs/'
    substituteInPlace src/main.rs \
      --replace-fail '../../profile' '../profile'
    cp '${bundle}/profiles/wasmtime-release-profile.v1' profile
    python3 profile.py profile ${lib.optionalString avm12 "--avm-1-2"} > src/prices.rs
  '';

  doCheck = false;
  meta = {
    description = "Rattle's pinned AVM host stand";
    mainProgram = "rattle-avm-stand";
    platforms = lib.platforms.linux;
  };
}
