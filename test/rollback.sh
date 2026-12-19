#!/bin/zsh
# sb rollback: put the code back to the last version that passed `sb test`. History is kept; this adds a commit, it does not erase one.
ROOT=${0:A:h:h}; cd $ROOT || exit 1
NOW=$(git rev-parse HEAD)
TAG=$(git tag -l 'passed-*' --sort=-creatordate | while read t; do [[ $(git rev-parse "$t^{commit}") != $NOW ]] && { echo $t; break }; done)
[[ -n $(git status --porcelain) ]] && { print "sb: there are changes that are not committed. Commit or discard them first, so nothing is lost."; exit 1 }
[[ -z $TAG ]] && { print "sb: there is no earlier version that passed to go back to."; exit 1 }
print "sb: this puts the code back to ${TAG#passed-} (it is on $(<VERSION) now)."
read -q "REPLY?Go back? (y/n) " || { print; exit 1 }; print
git checkout $TAG -- bin src test routes.json VERSION && git commit -qm "Rollback to ${TAG#passed-}" && print "sb: back on ${TAG#passed-}. Open chats pick it up on the next message." && $ROOT/bin/sb stop
