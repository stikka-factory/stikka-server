{
  description = "stikka-server dev environment";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" "x86_64-darwin" "aarch64-darwin" ];
      forAll = f: nixpkgs.lib.genAttrs systems (s: f nixpkgs.legacyPackages.${s});
    in {
      # nix develop      -> node + postgres (npm run dev, npm test, scripts/preview.sh)
      # nix run .#preview -> build the web app and serve it with a throwaway Postgres
      devShells = forAll (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [ nodejs_22 postgresql bashInteractive findutils coreutils chromium ];
          shellHook = ''
            echo "stikka-server dev shell: scripts/preview.sh builds and serves a preview on http://localhost:3000"
          '';
        };
      });
      apps = forAll (pkgs: {
        preview = {
          type = "app";
          program = toString (pkgs.writeShellScript "preview" ''
            export PATH=${pkgs.lib.makeBinPath (with pkgs; [ nodejs_22 postgresql findutils coreutils bash ])}:$PATH
            exec bash scripts/preview.sh "$@"
          '');
        };
      });
    };
}
