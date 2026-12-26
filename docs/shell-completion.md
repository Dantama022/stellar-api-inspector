# Shell Completion

`completion <shell>` prints a completion script for `bash`, `zsh` or `fish`. It only prints the script: it needs no network access and never changes your shell configuration.

Scripts are generated from the registered commands. They cover commands, subcommands, options, and options or arguments with fixed choices. Hidden commands and options are left out, as in `--help`. Commands that are not available in the current build are not included.

## Try it in the current session

```bash
# Bash
source <(stellar-api-inspector completion bash)

# Zsh, after compinit has run
source <(stellar-api-inspector completion zsh)

# Fish
stellar-api-inspector completion fish | source
```

The Bash that comes with macOS (3.2) cannot `source` from `<( )`. Use this instead:

```bash
eval "$(stellar-api-inspector completion bash)"
```

## Install permanently

**Bash**

```bash
mkdir -p ~/.local/share/stellar-api-inspector
stellar-api-inspector completion bash > ~/.local/share/stellar-api-inspector/completion.bash
echo 'source ~/.local/share/stellar-api-inspector/completion.bash' >> ~/.bashrc
```

**Zsh**

```bash
mkdir -p ~/.zfunc
stellar-api-inspector completion zsh > ~/.zfunc/_stellar-api-inspector
```

Add these lines to `~/.zshrc`, with `fpath` before `compinit`:

```bash
fpath=(~/.zfunc $fpath)
autoload -Uz compinit && compinit
```

**Fish**

```bash
stellar-api-inspector completion fish > ~/.config/fish/completions/stellar-api-inspector.fish
```

Generate the script again after updating the CLI.
