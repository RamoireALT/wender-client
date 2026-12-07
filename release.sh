#!/bin/sh
# Publish a launcher release: sets the version, tags it, pushes the tag.
# The Build launcher workflow then builds the installer and publishes the
# release that installed launchers update from.
set -e
cd "$(dirname "$0")/launcher"

VERSION="${1:-}"
if [ -z "$VERSION" ]; then
  echo "usage: sh release.sh BETA 0.1.1" >&2
  exit 1
fi
VERSION="${VERSION#v}"

echo "Setting version $VERSION"
npm version "$VERSION" --no-git-tag-version --allow-same-version

cd ..
git add launcher/package.json launcher/package-lock.json
git commit -m "Release v$VERSION" || echo "nothing to commit"
git tag -f "v$VERSION"
echo "Pushing v$VERSION"
git push
git push origin "refs/tags/v$VERSION"
echo
echo "Pushed v$VERSION — the Build launcher workflow now publishes the release."
echo "Watch it with: gh run watch   (or the Actions tab)"
echo
echo "Note: push only the tag for this version, never 'git push --tags'."
echo "A second workflow run for the same tag makes electron-builder upload"
echo "the blockmap to a duplicate release, and the update check then fails."
