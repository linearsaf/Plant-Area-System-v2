//! Unified operator CLI (`plant-worker ops ...`).
mod consumables;
mod dev_seed_cas;
mod drawings;
mod search;

pub fn usage() -> &'static str {
    "Usage: plant-worker ops <group> <command> [options]

Groups:
  drawings reconcile [--hash]
  drawings storage-copy [--dry-run]
  drawings import-legacy --dir <folder> [--uploader-id <id>] [--uploader-name <name>]
                         [--uploader-role admin|leader] [--dry-run] [--offline]
                         [--no-compress] [--limit N] [--only a,b] [--report <file>]
  search status [--target all|consumables|drawings]
  search reindex [--target all|consumables|drawings]
  consumables reconcile
  consumables import <json-file> [--dry-run|--apply]
  dev seed-cas [--reset] [--days N]"
}

pub fn run(args: &[String]) -> i32 {
    if args.is_empty() || matches!(args[0].as_str(), "--help" | "-h" | "help") {
        println!("{}", usage());
        return 0;
    }

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("ops runtime");

    let group = args[0].as_str();
    let rest = &args[1..];
    match group {
        "drawings" => rt.block_on(drawings::run(rest)),
        "search" => rt.block_on(search::run(rest)),
        "consumables" => rt.block_on(consumables::run(rest)),
        "dev" => rt.block_on(dev_seed_cas::run(rest)),
        other => {
            eprintln!(
                "plant-worker ops: grup '{other}' tidak dikenal.\n\n{}",
                usage()
            );
            2
        }
    }
}
