"use client";
import {useEffect,useRef} from 'react';
import CharacterAvatar from './CharacterAvatar';
import styles from './group-chat.module.css';
export type ProfileCharacter={name:string;avatar_url?:string|null};
export default function ProfilePhotoDialog({character,onClose}:{character:ProfileCharacter|null;onClose:()=>void}) {
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    if(character&&!dialog.current?.open)dialog.current?.showModal();
    if(!character&&dialog.current?.open)dialog.current.close();
  },[character]);
  return <dialog ref={dialog} className={styles.profileDialog} aria-label={character?`${character.name} 프로필 사진`:'프로필 사진'}
    onClose={onClose} onClick={e=>{if(e.target===e.currentTarget)dialog.current?.close();}}>
    <button type="button" className={styles.profileClose} aria-label="프로필 닫기" onClick={()=>dialog.current?.close()}>×</button>
    {character&&<><div className={styles.profileImage}><CharacterAvatar name={character.name} src={character.avatar_url} alt={`${character.name} 프로필 사진`} fit="contain"/></div>
      <h2>{character.name}</h2></>}
  </dialog>;
}
