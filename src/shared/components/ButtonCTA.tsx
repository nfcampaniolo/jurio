import { motion } from 'framer-motion';
import React from 'react';

interface ButtonCTAProps {
  children: React.ReactNode;
  onClick?: () => void;
  type?: 'button' | 'submit' | 'reset';
  disabled?: boolean;
}

export const ButtonCTA: React.FC<ButtonCTAProps> = ({
  children,
  onClick,
  type = 'button',
  disabled = false,
}) => {
  return (
    <motion.button
      type={type}
      disabled={disabled}
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
      onClick={onClick}
      className="
        px-5 py-3 rounded-md
        bg-ochre text-on-ochre
        font-semibold
        hover:bg-ochre-hover
        focus-visible:outline-none
        focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-ochre-text
        transition
        disabled:opacity-50 disabled:cursor-not-allowed
      "
    >
      {children}
    </motion.button>
  );
};

export const ButtonSecondCTA: React.FC<ButtonCTAProps> = ({
  children,
  onClick,
  type = 'button',
  disabled = false,
}) => {
  return (
   <motion.button
      type={type}
      disabled={disabled}
      whileHover={{ scale: 1.02 }}
      whileTap={{ scale: 0.98 }}
      onClick={onClick}
      className="
        px-5 py-2 rounded-md
        border border-ochre-text
        text-ochre-text
        bg-transparent
        font-semibold

        dark:border-ochre
        dark:text-ochre

        focus-visible:outline-none
        focus-visible:ring-2 focus-visible:ring-offset-2
        focus-visible:ring-ochre-text
        dark:focus-visible:ring-ochre
        transition
        disabled:opacity-50 disabled:cursor-not-allowed
      "
    >
      {children}
    </motion.button>
  );
};
